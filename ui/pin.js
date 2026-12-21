// Only owner setup transports the derived credential. A cashier sends a
// one-use HMAC covering the requested amount and this particular staff link.
export async function pinProof(pin, link) {
  if (typeof pin !== 'string' || !/^\d{8,12}$/.test(pin))
    throw Error('Use 8–12 digits for the ATM PIN.')
  if (!globalThis.crypto?.subtle)
    throw Error('ATM requires HTTPS or localhost.')
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(pin),
    'PBKDF2',
    false,
    ['deriveBits']
  )
  const bytes = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      iterations: 600000,
      salt: enc.encode('pos:atm:v1:' + link)
    },
    key,
    256
  )
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('')
}

export async function authorizeWithdrawal(pin, link, amount, {salt, nonce}) {
  const credential = await pinProof(pin, link)
  const enc = new TextEncoder()
  const digest = await crypto.subtle.digest(
    'SHA-256',
    enc.encode(salt + ':' + credential)
  )
  const key = await crypto.subtle.importKey(
    'raw',
    digest,
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign']
  )
  const message = JSON.stringify(['pos:atm:issue:v1', link, amount, nonce])
  const signature = await crypto.subtle.sign('HMAC', key, enc.encode(message))
  const proof = Array.from(new Uint8Array(signature), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('')
  return {amount, nonce, proof}
}
