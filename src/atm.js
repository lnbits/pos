import {hmac} from '@noble/hashes/hmac'
import {sha256} from '@noble/hashes/sha256'
import {bytesToHex, hexToBytes} from '@noble/hashes/utils'
import {fail, integer, identifier} from './domain.js'

function equalBytes(a, b) {
  return (
    a.length === b.length &&
    a.reduce((diff, n, i) => diff | (n ^ b[i]), 0) === 0
  )
}

function derive(pin, salt) {
  if (typeof pin !== 'string' || !/^[a-f0-9]{64}$/.test(pin))
    fail('Invalid PIN proof.')
  return sha256(salt + ':' + pin)
}

// Sync exports serialize terminal administration with payment dispatch. Use a
// storage transaction for the decision as well, including after a lost commit.
export function atm(host, terminal, access) {
  const {db} = host
  const read = (id) => db.get('atm', id)
  const write = (row) => db.set('atm', row)
  function authorizeLink(link) {
    const {t, settings} = access(link, true),
      a = read(t.id),
      now = host.now()
    if (!a || a.link !== link || a.wallet !== settings.wallet)
      fail('ATM is disabled.')
    if (now < a.locked_until) fail('ATM is locked. Try later.')
    if (a.voucher && db.get('vouchers', a.voucher)?.status === 'review')
      fail('The owner must review the previous withdrawal and reset the ATM.')
    if (now < a.next_at) fail('Withdrawal cooldown is active.')
    return {t, a, now}
  }
  function ticket(id) {
    const voucher = db.get('vouchers', identifier(id))
    if (
      !voucher ||
      voucher.status !== 'issued' ||
      host.now() >= voucher.expires
    )
      fail('Code unavailable or expired.')
    const a = read(voucher.terminal_id)
    if (!a || a.voucher !== id) fail('Code revoked.')
    const {t, settings} = access(a.link, true)
    if (t.id !== voucher.terminal_id || settings.wallet !== a.wallet)
      fail('Code revoked.')
    integer(
      voucher.amount,
      'withdrawal amount',
      1,
      Math.min(a.limit_sat, a.remaining_sat)
    )
    return {voucher, a}
  }
  function status(v, a) {
    const state =
      v.status !== 'issued'
        ? v.status
        : host.now() >= v.expires
          ? 'expired'
          : a?.voucher === v.id
            ? 'issued'
            : 'revoked'
    return {id: v.id, amount: v.amount, status: state, expires: v.expires}
  }
  return {
    active(t) {
      const a = read(t.id)
      return (
        !!a &&
        t.active &&
        a.link === t.cashier_link &&
        a.wallet === JSON.parse(t.data_json).wallet
      )
    },
    configureAtm(input) {
      const t = terminal(input.id)
      if (input.disable === true) {
        if (read(t.id)) db.delete('atm', t.id)
        return {enabled: false}
      }
      if (!t.active) fail('Enable this terminal first.')
      const salt = host.id('salt')
      const origin = input.origin
      if (
        typeof origin !== 'string' ||
        origin.length > 230 ||
        !/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$|^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(
          origin
        )
      )
        fail('Use the LNbits HTTPS origin.')
      const limit = integer(input.limit_sat, 'maximum', 1, 100000000)
      const wallet = JSON.parse(t.data_json).wallet
      if (
        !host
          .wallets()
          .some((w) => w.id === wallet && w.wallet_type === 'lightning')
      )
        fail('Select an owned Lightning wallet.')
      write({
        id: t.id,
        link: t.cashier_link,
        wallet,
        origin,
        salt,
        digest: bytesToHex(derive(input.credential, salt)),
        failures: 0,
        locked_until: 0,
        nonce: '',
        nonce_expires: 0,
        limit_sat: limit,
        remaining_sat: integer(
          input.budget_sat ?? limit,
          'ATM budget',
          limit,
          100000000
        ),
        interval: integer(input.interval, 'cooldown', 60, 86400),
        next_at: read(t.id)?.next_at || 0,
        voucher: ''
      })
      return {enabled: true}
    },
    atmChallenge(input) {
      return db.transaction(() => {
        const {a, now} = authorizeLink(input.link)
        // Asking for another challenge must not clear a lock or invalidate a
        // concurrent cashier's proof before it can be verified.
        if (!a.nonce || now >= a.nonce_expires) {
          a.nonce = host.id('issue')
          a.nonce_expires = now + 90
          write(a)
        }
        return {nonce: a.nonce, salt: a.salt}
      })
    },
    issueAtm(input) {
      const result = db.transaction(() => {
        const {t, a, now} = authorizeLink(input.link)
        if (!a.nonce || input.nonce !== a.nonce || now >= a.nonce_expires)
          fail('Authorization expired. Enter your PIN again.')
        const amount = integer(
          input.amount,
          'withdrawal amount',
          1,
          a.limit_sat
        )
        if (amount > a.remaining_sat) fail('Insufficient ATM budget.')
        const message = JSON.stringify([
          'pos:atm:issue:v1',
          a.link,
          amount,
          a.nonce
        ])
        const expected = hmac(sha256, hexToBytes(a.digest), message)
        a.nonce = ''
        a.nonce_expires = 0
        if (
          typeof input.proof !== 'string' ||
          !/^[a-f0-9]{64}$/.test(input.proof) ||
          !equalBytes(expected, hexToBytes(input.proof))
        ) {
          if (++a.failures >= 5) {
            a.locked_until = now + 900
            a.failures = 0
          }
          write(a)
          return null // Commit the failed attempt before returning the error.
        }
        const id = host.id('atm'),
          voucher = {
            id,
            terminal_id: t.id,
            amount,
            expires: now + 180,
            status: 'issued',
            challenge: bytesToHex(sha256(host.id('k') + host.id('k'))),
            payment_hash: ''
          }
        db.set('vouchers', voucher)
        write({...a, failures: 0, voucher: id, next_at: now + a.interval})
        return {
          ...status(voucher, {voucher: id}),
          url: a.origin + '/api/v1/ext/pos/withdraw/' + id
        }
      })
      if (!result) fail('Invalid ATM PIN.')
      return result
    },
    atmStatus(input) {
      const {t} = access(input.link, true),
        v = db.get('vouchers', identifier(input.id))
      if (!v || v.terminal_id !== t.id) fail('Withdrawal unavailable.')
      return status(v, read(t.id))
    },
    atmHistory(input) {
      const t = terminal(input.id),
        a = read(t.id)
      return db
        .list('vouchers', {terminal_id: t.id}, 50, 0)
        .rows.map((v) => ({...status(v, a), payment_hash: v.payment_hash}))
    },
    offer(input) {
      const {a, voucher: v} = ticket(input.id)
      return {
        tag: 'withdrawRequest',
        k1: v.challenge,
        callback: a.origin + '/api/v1/ext/pos/redeem/' + v.id,
        defaultDescription: 'PoS ATM',
        minWithdrawable: v.amount * 1000,
        maxWithdrawable: v.amount * 1000
      }
    },
    redeem(input) {
      if (
        typeof input.pr !== 'string' ||
        input.pr.length > 4096 ||
        !host.valid(input.pr)
      )
        fail('Invalid request.')
      const invoice = host.decode(input.pr)
      const {a, voucher: v} = db.transaction(() => {
        const {a, voucher: v} = ticket(input.id)
        if (input.k1 !== v.challenge) fail('Invalid request.')
        if (
          !invoice.paymentHash ||
          Number(invoice.amountMsat) !== v.amount * 1000 ||
          !(Number(invoice.expiresAt) > host.now())
        )
          fail('Check invoice amount and expiry.')
        if (
          db.list('vouchers', {payment_hash: invoice.paymentHash}, 1, 0).rows
            .length
        )
          fail('Invoice already used.')
        v.payment_hash = invoice.paymentHash
        v.status = 'review'
        db.set('vouchers', v)
        write({
          ...a,
          remaining_sat: a.remaining_sat - v.amount,
          next_at: host.now() + a.interval
        })
        return {a, voucher: v}
      })
      const result = host.payInvoice(
        a.wallet,
        input.pr,
        v.amount,
        'PoS ATM ' + v.id
      )
      if (
        result.ok &&
        result.paymentHash === v.payment_hash &&
        Number(result.amountMsat) === v.amount * 1000 &&
        result.success &&
        !result.pending
      ) {
        v.status = 'paid'
        db.set('vouchers', v)
        return {status: 'OK'}
      }
      fail('Payment unconfirmed. Ask the owner to check wallet history.')
    }
  }
}
