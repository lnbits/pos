import {sha256} from '@noble/hashes/sha256';
import {bytesToHex, hexToBytes} from '@noble/hashes/utils';
import {fail, integer, identifier} from './domain.js';

function equalBytes(a,b){return a.length===b.length&&a.reduce((diff,n,i)=>diff|(n^b[i]),0)===0;}

function derive(pin,salt) {
  if(typeof pin!=='string'||!/^[a-f0-9]{64}$/.test(pin)) fail('Invalid PIN proof.');
  return sha256(salt+':'+pin);
}

// All handlers run under the same owner sync lock. A new authorization
// invalidates the previously issued code. No payment is retried after dispatch.
export function atm(host,terminal,access) {
  const {db}=host;
  const read=id=>db.get('atm',id);
  const write=row=>db.set('atm',row);
  function ticket(id) {
    const voucher=db.get('vouchers',identifier(id));
    if(!voucher || voucher.status!=='issued' || host.now()>=voucher.expires) fail('Code unavailable or expired.');
    const t=terminal(voucher.terminal_id), a=read(t.id);
    if(!t.active||!a||a.voucher!==id||a.link!==t.cashier_link||a.wallet!==JSON.parse(t.data_json).wallet) fail('Code revoked.');
    return {voucher,a};
  }
  function status(v) {
    return {id:v.id,amount:v.amount,status:v.status==='issued'&&host.now()>=v.expires?'expired':v.status,expires:v.expires};
  }
  return {
    active(t) {
      const a=read(t.id);
      return !!a && a.link===t.cashier_link && a.wallet===JSON.parse(t.data_json).wallet;
    },
    configureAtm(input) {
      const t=terminal(input.id);
      if(input.disable===true){if(read(t.id))db.delete('atm',t.id);return {enabled:false};}
      if(!t.active)fail('Enable this terminal first.');
      const salt=host.id('salt');
      const origin=input.origin;
      if(typeof origin!=='string'||origin.length>230||!/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$|^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(origin))fail('Use the LNbits HTTPS origin.');
      write({id:t.id,link:t.cashier_link,wallet:JSON.parse(t.data_json).wallet,origin,
        salt,digest:bytesToHex(derive(input.pin,salt)),failures:0,locked_until:0,
        limit_sat:integer(input.limit_sat,'maximum',1,100000000),interval:integer(input.interval,'cooldown',60,86400),
        next_at:read(t.id)?.next_at||0,voucher:''});
      return {enabled:true};
    },
    issueAtm(input) {
      const {t}=access(input.link,true),a=read(t.id),now=host.now();
      if(!a || a.link!==input.link || a.wallet!==JSON.parse(t.data_json).wallet)fail('ATM is disabled.');
      if(now<a.locked_until)fail('ATM is locked. Try later.');
      if(!equalBytes(derive(input.pin,a.salt),hexToBytes(a.digest))){
        if(++a.failures>=5){a.locked_until=now+900;a.failures=0;}
        write(a);fail('Invalid ATM PIN.');
      }
      if(now<a.next_at)fail('Withdrawal cooldown is active.');
      const amount=integer(input.amount,'withdrawal amount',1,a.limit_sat);
      const id=host.id('atm'),voucher={id,terminal_id:t.id,amount,expires:now+180,status:'issued',challenge:bytesToHex(sha256(host.id('k')+host.id('k'))),payment_hash:''};
      db.set('vouchers',voucher);
      write({...a,failures:0,voucher:id,next_at:now+a.interval});
      return {...status(voucher),url:a.origin+'/api/v1/ext/pos/withdraw/'+id};
    },
    atmStatus(input) {
      const {t}=access(input.link,true),v=db.get('vouchers',identifier(input.id));
      if(!v||v.terminal_id!==t.id)fail('Withdrawal unavailable.');
      if(v.status==='issued' && read(t.id)?.voucher!==v.id)return {...status(v),status:'revoked'};
      return status(v);
    },
    atmHistory(input) {
      return db.list('vouchers',{terminal_id:terminal(input.id).id},50,0).rows.map(v=>({...status(v),payment_hash:v.payment_hash}));
    },
    offer(input) {
      const {a,voucher:v}=ticket(input.id);
      return {tag:'withdrawRequest',k1:v.challenge,callback:a.origin+'/api/v1/ext/pos/redeem/'+v.id,
        defaultDescription:'PoS ATM',minWithdrawable:v.amount*1000,maxWithdrawable:v.amount*1000};
    },
    redeem(input) {
      const {a,voucher:v}=ticket(input.id);
      if(input.k1!==v.challenge || typeof input.pr!=='string'||input.pr.length>4096||!host.valid(input.pr))fail('Invalid request.');
      const invoice=host.decode(input.pr);
      if(!invoice.paymentHash||Number(invoice.amountMsat)!==v.amount*1000||!(Number(invoice.expiresAt)>host.now()))fail('Check invoice amount and expiry.');
      if(db.list('vouchers',{payment_hash:invoice.paymentHash},1,0).rows.length)fail('Invoice already used.');
      v.payment_hash=invoice.paymentHash;
      v.status='review';
      db.set('vouchers',v);
      const result=host.payInvoice(a.wallet,input.pr,v.amount,'PoS ATM '+v.id);
      if(result.ok && result.paymentHash===v.payment_hash && result.success && !result.pending){
        v.status='paid';db.set('vouchers',v);
        return {status:'OK'};
      }
      fail('Payment unconfirmed. Ask the owner to check wallet history.');
    }
  };
}
