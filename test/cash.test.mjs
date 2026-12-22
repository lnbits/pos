import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fixture} from './fixture.mjs';
import {createPos,invoke} from '../src/pos.js';

const settings={currency:'USD',fiat_wallet:'alice_fiat',cash_enabled:true};
const payment={status:'success',paymentHash:'a'.repeat(64)};
const credit={...payment,amountMsat:12340000n,success:true,pending:false};

function approve(receipt) {
  return {id:receipt.terminal_id,checkout_id:receipt.id,total_minor:receipt.sale.total_minor,
    currency:receipt.sale.currency,wallet_id:receipt.wallet_id,cash_token:receipt.cash_token,action:'confirm'};
}

function setup() {
  const h=fixture();
  const calls=[];
  h.host.recordCashPayment=request=>{calls.push(request);return payment;};
  const rate=h.host.rate;
  h.host.rate=()=>assert.fail('A public cash request must not require a rate.');
  const t=h.create({...settings,remote_enabled:true,tax_default:20,tax_inclusive:false,
    tips_enabled:true,tip_wallet:'alice_tips',revenue_address:'test@example.com',revenue_percent:10,
    products:[{id:'product_01',title:'Tea',price:'5.00'}]});
  const input=h.sale(t,{method:'cash',tip:'0.34',items:[{product_id:'product_01',quantity:2}],
    total_minor:1,currency:'JPY',wallet_id:'bob_fiat',action:'confirm',status:'paid',payment_hash:payment.paymentHash});
  const c=h.pos.createCheckout(input);
  const receipt=h.pos.saleReceipt({checkoutId:c.id});
  h.host.rate=rate;
  h.host.refreshPayment=(wallet,hash)=>{
    assert.equal(wallet,'alice_fiat');
    assert.equal(hash,payment.paymentHash);
    const saved=h.host.db.get('checkouts',c.id);
    assert.equal(saved.status,'review');
    assert.equal(saved.payment_hash,hash);
    return credit;
  };
  return {h,t,c,input,receipt,approval:approve(receipt),calls};
}

function checkStatus({h,c,t,approval},status) {
  const pos=createPos(h.host);
  h.host.invoiceStatus=h.host.refreshPayment=()=>assert.fail('Cash has no provider invoice.');
  const event={extension:'pos',paymentHash:payment.paymentHash,walletId:approval.wallet_id,status:'success',
    payment:{extension_context:{extension_id:'pos',source_id:c.id,wallet_id:approval.wallet_id}}};
  assert.deepEqual(pos.recordPayment(event),{ignored:true});
  assert.equal(pos.reconcile(approval).status,status);
  assert.equal(pos.getTerminal({link:t.display_link}).latest.status,status);
  assert.equal(pos.checkoutStatus({link:t.cashier_link,checkoutId:c.id}).status,status);
  assert.equal(pos.sales({id:t.id}).rows[0].status,status);
  assert.equal(pos.saleReceipt({checkoutId:c.id}).status,status);
  assert.deepEqual(h.payments,[]);
}

test('cash confirmation and receipt require the authenticated owner',()=>{
  const config=JSON.parse(readFileSync(new URL('../config.json',import.meta.url)));
  for (const [name,method] of [['record-cash','POST'],['sale-receipt','GET']]) {
    const routes=config.api_routes.filter(r=>r.export===name);
    assert.equal(routes.length,1);
    assert.equal(routes[0].method,method);
    assert.equal(routes[0].auth,'user');
    assert.deepEqual(config.wasm.exports.find(e=>e.name===name),{name,visibility:'authenticated',sync:true});
  }
  assert.ok(config.permissions.some(p=>p.id==='wallet.cash_settlement'));
});

test('cash requires explicit opt-in and a matching owned fiat wallet, independently of hosted checkout',()=>{
  const h=fixture();
  for (const cash_enabled of [undefined,false,'true',1]) {
    const t=h.create({...settings,provider:'stripe',cash_enabled});
    assert.equal(h.pos.getTerminal({link:t.cashier_link}).cash_enabled,false);
    assert.throws(()=>h.pos.createCheckout(h.sale(t,{method:'cash'})),/unavailable/);
  }
  for (const fiat_wallet of ['','bob_fiat','alice_lightning','alice_onchain']) {
    assert.throws(()=>h.create({...settings,fiat_wallet}),/wallet/);
  }
  for (const currency of ['EUR','sat']) assert.throws(()=>h.create({...settings,currency}),/currency/);
  const t=h.create(settings);
  assert.throws(()=>h.pos.createCheckout(h.sale(t,{method:'fiat'})),/unavailable/);
  const both=h.create({...settings,provider:'stripe'});
  assert.equal(h.pos.createCheckout(h.sale(both,{method:'fiat'})).status,'pending');
  assert.equal(h.pos.getTerminal({link:both.cashier_link}).cash_enabled,true);
});

test('cashier requests use calculated totals and never expose approval credentials or record a payment',()=>{
  const sale=setup();
  const {h,t,c,input,receipt,approval,calls}=sale;
  assert.equal(c.sale.tax_minor,200);
  assert.equal(c.sale.tip_minor,34);
  assert.equal(c.sale.total_minor,1234);
  assert.equal(c.sale.currency,'USD');
  assert.equal(c.amount_sat,null);
  assert.equal(c.sale.exchange_rate,null);
  assert.equal(c.payment_request,'');
  assert.equal(c.payment_hash,'');
  assert.equal(receipt.wallet_id,'alice_fiat');
  assert.equal(receipt.terminal_id,t.id);
  assert.ok(receipt.cash_token);
  h.host.rate=()=>assert.fail('Public cash views and retries must not require a rate.');
  const cashier={link:t.cashier_link,checkoutId:c.id};
  for (const projection of [c,h.pos.getTerminal(cashier),h.pos.getTerminal({link:t.display_link}),
    h.pos.checkoutStatus({...cashier,...approval}),h.pos.publicHistory(cashier),h.pos.sales({})]) {
    const json=JSON.stringify(projection);
    for(const secret of [receipt.cash_token,t.id,t.cashier_link,receipt.wallet_id,'cash_token']) {
      assert.equal(json.includes(secret),false);
    }
  }
  assert.throws(()=>h.pos.createCheckout({...input,link:t.display_link}),/unavailable/);
  assert.deepEqual(h.pos.createCheckout(input),c);
  assert.throws(()=>h.pos.createCheckout({...input,tip:'1.00'}),/does not match/);
  checkStatus(sale,'pending');
  assert.equal(h.invoices.size,0);
  assert.equal(calls.length,0);
});

test('approval binds the saved sale, terminal, amount, unit, wallet, token and owner',()=>{
  const {h,approval,calls}=setup();
  h.host.rate=()=>assert.fail('Only valid owner approvals may request a rate.');
  for (const [key,value] of Object.entries({id:'pos_other',checkout_id:'sale_other',total_minor:1233,
    currency:'EUR',wallet_id:'bob_fiat',cash_token:'bad_token',action:'pay'})) {
    assert.throws(()=>h.pos.recordCash({...approval,[key]:value}));
    assert.throws(()=>h.pos.recordCash({...approval,[key]:undefined}));
  }
  assert.throws(()=>h.pos.recordCash({...approval,total_minor:'1234'}));
  h.owner='bob';
  assert.throws(()=>h.pos.recordCash(approval),/unavailable/);
  h.owner='alice';
  const t=h.create();
  const invoice=h.pos.createCheckout(h.sale(t));
  assert.throws(()=>h.pos.recordCash({...approval,id:t.id,checkout_id:invoice.id}),/receipt/);
  assert.equal(calls.length,0);
});

test('a disabled, deleted or changed terminal, revoked link or unavailable wallet blocks cash confirmation',()=>{
  for (const change of [
    (h,t)=>h.pos.disableTerminal(t),
    (h,t)=>h.pos.deleteTerminal(t),
    (h,t)=>h.pos.rotateLinks(t),
    (h,t)=>h.host.db.set('links',{...h.host.db.get('links',t.cashier_link),revoked:true}),
    (h,t)=>h.pos.saveTerminal({...t,cash_enabled:false}),
    (h,t)=>{
      const wallets=h.host.wallets();
      h.host.wallets=()=>[...wallets,{id:'alice_other',wallet_type:'fiat',currency:'USD'}];
      h.pos.saveTerminal({...t,fiat_wallet:'alice_other'});
    },
    h=>{h.host.wallets=()=>[];},
    h=>{h.host.wallets=()=>[{id:'alice_fiat',wallet_type:'fiat',currency:'EUR'}];}
  ]) {
    const {h,t,approval,calls}=setup();
    change(h,t);
    assert.throws(()=>h.pos.recordCash(approval),/unavailable|changed/);
    assert.equal(h.pos.recordCash({...approval,action:'reject'}).status,'failed');
    assert.equal(calls.length,0);
  }
});

test('confirming cash reserves once before dispatch and preserves payment proof after restart',()=>{
  const sale=setup();
  const {h,c,approval,calls}=sale;
  const record=h.host.recordCashPayment;
  let rates=0;
  h.host.rate=currency=>{
    assert.equal(currency,'USD');
    assert.equal(++rates,1);
    return {rate:1000};
  };
  h.host.recordCashPayment=request=>{
    assert.equal(h.host.db.get('checkouts',c.id).status,'review');
    assert.equal(createPos(h.host).recordCash(approval).status,'review');
    return record(request);
  };
  const paid=h.pos.recordCash(approval);
  assert.equal(paid.status,'paid');
  assert.equal(rates,1);
  assert.equal(h.pos.saleReceipt({checkoutId:c.id}).amount_msat,12340000);
  assert.equal(paid.payment_hash,payment.paymentHash);
  assert.deepEqual(calls,[{walletId:'alice_fiat',amount:12.34,currency:'USD',memo:'PoS cash '+c.id}]);
  const restarted=createPos(h.host);
  assert.deepEqual(restarted.recordCash(approval),paid);
  assert.deepEqual(restarted.recordCash({...approval,action:'reject'}),paid);
  assert.equal(restarted.saleReceipt({checkoutId:c.id}).cash_token,undefined);
  checkStatus(sale,'paid');
  assert.equal(calls.length,1);
});

test('rejection is final and never dispatches, including when a stale confirmation arrives',()=>{
  const sale=setup();
  const {h,approval,calls}=sale;
  h.host.rate=()=>assert.fail('Rejections and stale confirmations must not fetch rates.');
  assert.equal(h.pos.recordCash({...approval,action:'reject'}).status,'failed');
  assert.equal(createPos(h.host).recordCash(approval).status,'failed');
  checkStatus(sale,'failed');
  assert.equal(calls.length,0);
});

test('a failed reservation transaction dispatches nothing and can be explicitly retried',()=>{
  const {h,c,approval,calls}=setup();
  const tx=h.host.db.transaction;
  h.host.db.transaction=action=>tx(()=>{action();throw Error('Storage commit unavailable');});
  assert.throws(()=>h.pos.recordCash(approval),/commit/);
  assert.equal(h.host.db.get('checkouts',c.id).status,'pending');
  assert.equal(calls.length,0);
  h.host.db.transaction=tx;
  assert.equal(createPos(h.host).recordCash(approval).status,'paid');
  assert.equal(calls.length,1);
});

test('uncertain cash entries stay reserved across restart, polling, events and repeated owner actions',()=>{
  for (const outcome of ['trap','write',null,{...payment,status:'pending'},{...payment,status:'failed'},
    {...payment,paymentHash:''},{...payment,paymentHash:'bad-hash'}]) {
    const sale=setup();
    const {h,c,approval,calls}=sale;
    h.host.recordCashPayment=request=>{
      calls.push(request);
      if (outcome==='trap') throw Error('private host error');
      return outcome==='write' ? payment : outcome;
    };
    const set=h.host.db.set;
    h.host.db.set=(table,row)=>{
      if (outcome==='write' && row.status==='paid') throw Error('private commit error');
      set(table,row);
    };
    const response=JSON.parse(invoke(h.pos,'recordCash',JSON.stringify(approval)));
    if (outcome==='trap' || outcome==='write') {
      assert.equal(response.ok,false);
      assert.doesNotMatch(response.error,/private/);
    } else assert.equal(response.data.status,'review');
    const restarted=createPos(h.host);
    assert.equal(restarted.recordCash(approval).status,'review');
    assert.equal(restarted.recordCash({...approval,action:'reject'}).status,'review');
    const receipt=restarted.saleReceipt({checkoutId:c.id});
    assert.equal(receipt.cash_token,undefined);
    assert.equal(receipt.payment_hash,outcome==='write' ? payment.paymentHash : '');
    checkStatus(sale,'review');
    assert.equal(calls.length,1);
  }
});

test('cash respects fiat precision and refuses a fourth decimal that core would round',()=>{
  for (const [currency,price] of [['JPY','100'],['KWD','2.345'],['CLF','7.8910'],['UYW','1.2345']]) {
    const h=fixture();
    const wallets=h.host.wallets();
    wallets.find(w=>w.wallet_type==='fiat').currency=currency;
    h.host.wallets=()=>wallets;
    h.host.currencies=()=>[currency];
    const t=h.create({...settings,currency,products:[{id:'product_01',title:'Tea',price}]});
    const input=h.sale(t,{method:'cash'});
    if (currency==='UYW') {
      assert.throws(()=>h.pos.createCheckout(input),/three decimal/);
      assert.equal(h.pos.sales({}).total,0);
      continue;
    }
    const c=h.pos.createCheckout(input);
    h.host.refreshPayment=()=>credit;
    h.host.recordCashPayment=request=>{
      assert.equal(request.amount,Number(price));
      assert.equal(request.currency,currency);
      return payment;
    };
    assert.equal(h.pos.recordCash(approve(h.pos.saleReceipt({checkoutId:c.id}))).status,'paid');
  }
});

test('cashier retries recover the original receipt across catalog and payment settings changes',()=>{
  const {h,t,c,input,approval,calls}=setup();
  h.pos.saveTerminal({...t,products:[],tips_enabled:false,cash_enabled:false});
  const restarted=createPos(h.host);
  assert.deepEqual(restarted.createCheckout(input),c);
  assert.throws(()=>restarted.createCheckout({...input,method:'lightning'}),/retry/);
  assert.throws(()=>restarted.createCheckout({...input,items:[{product_id:'product_01',quantity:1}]}),/retry/);
  assert.throws(()=>restarted.createCheckout({...input,note:'changed'}),/retry/);
  assert.throws(()=>restarted.createCheckout({...input,action_id:'different_action'}),/unavailable/);
  assert.throws(()=>restarted.recordCash(approval),/changed/);
  restarted.recordCash({...approval,action:'reject'});
  assert.equal(restarted.createCheckout(input).status,'failed');
  assert.equal(restarted.sales({}).total,1);
  assert.equal(calls.length,0);
});

test('owner preflight rejects a zero-sat cash entry before reservation and accepts exactly one satoshi',()=>{
  const h=fixture();
  const wallets=h.host.wallets();
  wallets.find(w=>w.wallet_type==='fiat').currency='IDR';
  h.host.wallets=()=>wallets;
  h.host.currencies=()=>['IDR'];
  const t=h.create({...settings,currency:'IDR',products:[{id:'product_01',title:'Tea',price:'1.00'}]});
  h.host.rate=()=>assert.fail('Public cash must not fetch rates.');
  const c=h.pos.createCheckout(h.sale(t,{method:'cash'}));
  const approval=approve(h.pos.saleReceipt({checkoutId:c.id}));
  const tx=h.host.db.transaction;
  let inTransaction=false,records=0;
  h.host.db.transaction=action=>tx(()=>{
    inTransaction=true;
    try{return action();}finally{inTransaction=false;}
  });
  h.host.recordCashPayment=()=>{records++;return payment;};
  for (const rate of [0.5,0.99999,0,-1,NaN,Infinity]) {
    h.host.rate=currency=>{
      assert.equal(currency,'IDR');
      assert.equal(inTransaction,false);
      return {rate};
    };
    assert.throws(()=>h.pos.recordCash(approval),/one satoshi|rate is unavailable/);
    assert.equal(h.pos.saleReceipt({checkoutId:c.id}).status,'pending');
    assert.equal(records,0);
  }
  h.host.rate=()=>({rate:1});
  h.host.refreshPayment=()=>({...credit,amountMsat:1000n});
  assert.equal(h.pos.recordCash(approval).status,'paid');
  assert.equal(h.pos.saleReceipt({checkoutId:c.id}).amount_msat,1000);
  assert.equal(records,1);
});

test('cash confirmation rechecks pending state if rejection races the rate lookup',()=>{
  const {h,approval,calls}=setup();
  h.host.rate=()=>{
    assert.equal(createPos(h.host).recordCash({...approval,action:'reject'}).status,'failed');
    return {rate:1000};
  };
  assert.equal(h.pos.recordCash(approval).status,'failed');
  assert.equal(calls.length,0);
});

test('a zero, mismatched or unverified credit stays in review with its payment hash and no second dispatch',()=>{
  for (const result of ['trap',null,{amountMsat:0n},{amountMsat:-1n},{amountMsat:2n**63n},
    {amountMsat:true},{paymentHash:'b'.repeat(64)},{status:'failed'},{pending:true},{success:false}]) {
    const sale=setup();
    const {h,c,approval,calls}=sale;
    let lookups=0;
    h.host.refreshPayment=(wallet,hash)=>{
      lookups++;
      assert.equal(wallet,approval.wallet_id);
      assert.equal(hash,payment.paymentHash);
      const saved=h.pos.saleReceipt({checkoutId:c.id});
      assert.equal(saved.status,'review');
      assert.equal(saved.payment_hash,hash);
      if(result==='trap')throw Error('interrupted after core credit');
      return result===null ? null : {...credit,...result};
    };
    if (result==='trap') assert.throws(()=>h.pos.recordCash(approval),/interrupted/);
    else assert.equal(h.pos.recordCash(approval).status,'review');
    h.host.rate=()=>assert.fail('Never retry a dispatched cash transaction.');
    const restarted=createPos(h.host);
    assert.equal(restarted.recordCash(approval).status,'review');
    assert.equal(restarted.recordCash({...approval,action:'reject'}).status,'review');
    const receipt=restarted.saleReceipt({checkoutId:c.id});
    assert.equal(receipt.payment_hash,payment.paymentHash);
    assert.equal(receipt.amount_msat,0);
    checkStatus(sale,'review');
    assert.equal(lookups,1);
    assert.equal(calls.length,1);
  }
});
