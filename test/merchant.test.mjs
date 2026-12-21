import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
import {fixture} from './fixture.mjs';

function sign(h,{pin,link,amount}){
  const {nonce,salt}=h.pos.atmChallenge({link});
  const digest=createHash('sha256').update(salt+':'+pin).digest();
  const proof=createHmac('sha256',digest).update(JSON.stringify(['pos:atm:issue:v1',link,amount,nonce])).digest('hex');
  return {link,amount,nonce,proof};
}
function issue(h,input) {
  return h.pos.issueAtm(sign(h,input));
}
function counter(){
  const h=fixture(),t=h.create({remote_enabled:true,tabs_enabled:true});
  const config={id:t.id,credential:'a'.repeat(64),limit_sat:200,budget_sat:500,interval:60,origin:'https://example.com'};
  h.pos.configureAtm(config);
  const input={link:t.cashier_link,pin:config.credential,amount:123};
  h.host.valid=()=>true;
  h.host.decode=()=>({paymentHash:'b'.repeat(64),amountMsat:123000n,expiresAt:BigInt(h.clock+3600)});
  return {h,t,config,input};
}
test('ATM rejects display, wrong PIN, over-limit amounts and guessing',()=>{
  const {h,t,input}=counter();
  assert.throws(()=>issue(h,{...input,link:t.display_link}));
  assert.throws(()=>issue(h,{...input,amount:201}));
  assert.equal(JSON.stringify([...h.rows]).includes(input.pin),false);
  for(let i=0;i<5;i++)assert.throws(()=>issue(h,{...input,pin:'0'.repeat(64)}),/Invalid ATM PIN/);
  assert.throws(()=>issue(h,input),/locked/);
  h.clock+=901;
  const voucher=issue(h,input);
  assert.equal(voucher.status,'issued');
  assert.throws(()=>issue(h,input),/cooldown/);
  assert.equal(JSON.stringify(h.pos.getTerminal({link:t.cashier_link})).includes('digest'),false);
});
test('ATM rejects changed challenge, mismatched amount, reused invoice and voucher',()=>{
  const {h,input}=counter();
  const {id}=issue(h,input);
  const offer=h.pos.offer({id});
  assert.equal(offer.minWithdrawable,123000);
  const request={id,k1:offer.k1,pr:'lnbc'};
  assert.throws(()=>h.pos.redeem({...request,k1:'wrong'}));
  const decode=h.host.decode;
  h.host.decode=()=>({...decode(),amountMsat:200000n});
  assert.throws(()=>h.pos.redeem(request),/amount/);
  h.host.decode=decode;
  assert.equal(h.pos.redeem(request).status,'OK');
  assert.throws(()=>h.pos.redeem(request));
  h.clock+=61;
  const next=issue(h,input);
  assert.throws(()=>h.pos.redeem({id:next.id,k1:h.pos.offer(next).k1,pr:'lnbc'}),/already/);
  assert.equal(h.payments.length,1);
});
test('ATM expires and fails closed on uncertain payments and rotation',()=>{
  const {h,t,input,config}=counter();
  let v=issue(h,input);
  h.clock+=181;
  assert.throws(()=>h.pos.offer(v));
  v=issue(h,input);
  const q={id:v.id,k1:h.pos.offer(v).k1,pr:'lnbc'};
  h.payThrows=true;
  assert.throws(()=>h.pos.redeem(q));
  assert.throws(()=>h.pos.redeem(q));
  assert.equal(h.pos.atmStatus({...input,id:v.id}).status,'review');
  h.clock+=61;
  assert.throws(()=>issue(h,input),/owner must review/);
  h.pos.configureAtm(config);
  v=issue(h,input);
  h.pos.rotateLinks({id:t.id});
  assert.throws(()=>h.pos.offer(v));
});
test('owner receipts and public manifests expose only intended data',()=>{
  const {h,t}=counter(),sale=h.pos.createCheckout(h.sale(t));
  assert.equal(h.pos.manifest({link:t.display_link}).icons.length,2);
  assert.equal(h.pos.saleReceipt({checkoutId:sale.id}).wallet_id,'alice_lightning');
  assert.equal(h.pos.saleReceipt({checkoutId:sale.id}).terminal_id,t.id);
  assert.equal(h.pos.checkoutStatus({link:t.cashier_link,checkoutId:sale.id}).wallet_id,undefined);
});
test('inventory imports only eligible products and syncs deduplicated paid sale',()=>{
  const h=fixture(),inventory='stock_1234',id='stock_product';
  const t=h.create({stock:{inventory,ids:[id]},products:[{id,price:'100',title:'Tea'}]});
  const writes=[];
  h.host.request=({extensionId,method,path,body})=>{
    assert.equal(extensionId,'stockmanager');
    if(method==='PATCH'){writes.push(JSON.parse(body));return {statusCode:200,body:'[]'};}
    return {statusCode:200,body:JSON.stringify(path==='/inventories'?[{id:inventory,currency:'sat'}]:{total:2,data:[{id,inventory_id:inventory,is_active:true,is_approved:true,name:'Tea',price:100,tags:'Hot, Drink'},{id:'stock_hidden',price:100,is_approved:false}]})};
  };
  const {products}=h.pos.catalog({id:t.id,inventory});
  assert.deepEqual(products.map(x=>x.id),[id]);
  assert.deepEqual(products[0].categories,['Hot','Drink']);
  const c=h.pos.createCheckout(h.sale(t,{items:[{product_id:id,quantity:1},{product_id:id,quantity:2}]}));
  const q={checkout_id:c.id};
  assert.throws(()=>h.pos.applyStock(q));
  h.markPaid(c.payment_hash);h.pos.reconcile(q);
  h.pos.applyStock(q);h.pos.applyStock(q);
  assert.deepEqual(writes[0].quantities,[3]);
  assert.deepEqual(writes[0],writes[1]);
});
test('tab charge requires owner approval and retries are pinned to one tab',()=>{
  const {h,t}=counter();
  const q=h.sale(t);
  const {id}=h.pos.requestTab(q);
  assert.equal(h.pos.requestTab(q).id,id);
  const tab='ot_myguest',writes=[];
  h.host.request=({extensionId,method,body})=>{
    assert.equal(extensionId,'opentabs');
    if(method==='GET')return {statusCode:200,body:JSON.stringify({id:tab,currency:'sats',status:'open'})};
    const data=JSON.parse(body);writes.push(data);
    if(writes.length===1)throw Error('timeout');
    return {statusCode:201,body:JSON.stringify({...data,tab_id:tab})};
  };
  assert.throws(()=>h.pos.approveTab({id,tab}));
  assert.throws(()=>h.pos.approveTab({id,tab:'ot_another'}));
  assert.throws(()=>h.pos.approveTab({id,reject:true}));
  h.pos.approveTab({id,tab});
  assert.deepEqual(writes[0],writes[1]);
  assert.equal(writes[0].amount,'100');
  assert.throws(()=>h.pos.approveTab({id,tab}));
});
test('PIN derivation is bound to the exact staff link',async()=>{
  const {pinProof}=await import('../ui/pin.js');
  await assert.rejects(pinProof('123','cashier_a'));
  const a=await pinProof('10397845','cashier_a');
  assert.match(a,/^[0-9a-f]{64}$/);
  assert.notEqual(a,await pinProof('10397845','cashier_b'));
});
test('malformed PINs, direct requests and revoked links cannot withdraw',()=>{
  const {h,t,input}=counter();
  for(const pin of [null,undefined,12345678,'12345678',{},'a'.repeat(65)]){
    assert.throws(()=>h.pos.issueAtm({...input,pin}));
  }
  const v=issue(h,input);
  const old=h.host.db.get('links',input.link);
  // A new link could have been written before a failed terminal update.
  h.host.db.set('links',{...old,id:'cash_orphan'});
  assert.throws(()=>h.pos.getTerminal({link:'cash_orphan'}));
  h.host.db.set('links',{...old,revoked:true});
  assert.throws(()=>h.pos.offer(v));
  assert.throws(()=>issue(h,input));
  assert.equal(h.payments.length,0);
  h.pos.disableTerminal({id:t.id});
  h.pos.saveTerminal(t);
  assert.equal(h.pos.listTerminals()[0].atm_enabled,false);
});

test('withdrawal budget is cumulative and cooldown restarts at redemption',()=>{
  const {h,input,config}=counter();
  h.pos.configureAtm({...config,budget_sat:200});
  const v=issue(h,input);
  h.clock+=100;
  const k1=h.pos.offer(v).k1;
  h.pos.redeem({id:v.id,k1,pr:'lnbc'});
  assert.throws(()=>issue(h,input),/cooldown/);
  h.clock+=61;
  assert.throws(()=>issue(h,input),/budget/);
  assert.equal(issue(h,{...input,amount:77}).amount,77);
});

test('claim and budget rollback together when reservation cannot be saved',()=>{
  const {h,input,t}=counter(),v=issue(h,input),k1=h.pos.offer(v).k1;
  const set=h.host.db.set;
  h.host.db.set=(table,row)=>{
    if(table==='atm')throw Error('interrupted');
    set(table,row);
  };
  assert.throws(()=>h.pos.redeem({id:v.id,k1,pr:'lnbc'}));
  assert.equal(h.host.db.get('atm',t.id).remaining_sat,500);
  assert.equal(h.pos.offer(v).k1,k1);
  assert.equal(h.payments.length,0);
});

test('ambiguous and mismatched payment replies are never marked paid or resent',()=>{
  for(const changes of [{amountMsat:4000},{paymentHash:'c'.repeat(64)},{pending:true},{success:false},{ok:false}]){
    const {h,input}=counter(),v=issue(h,input);
    let attempts=0;
    h.host.payInvoice=()=>{attempts++;return {ok:true,success:true,pending:false,paymentHash:'b'.repeat(64),amountMsat:123000,...changes};};
    const request={id:v.id,k1:h.pos.offer(v).k1,pr:'lnbc'};
    assert.throws(()=>h.pos.redeem(request),/unconfirmed/);
    assert.throws(()=>h.pos.redeem(request));
    assert.equal(h.pos.atmStatus({...input,id:v.id}).status,'review');
    assert.equal(attempts,1);
  }
});

test('OpenTabs fails closed on business errors and mismatched receipts',()=>{
  const {h,t}=counter(),q=h.sale(t),{id}=h.pos.requestTab(q),tab='ot_first';
  assert.notEqual(id,q.action_id);
  for(const response of [{ok:false},{source_id:'other'},{amount:1},{entry_type:'credit'},{source:'unknown'}]){
    h.host.request=({method,body})=>({statusCode:200,body:JSON.stringify(method==='GET'?
      {id:tab,status:'open',currency:'sats'}:{...JSON.parse(body),tab_id:tab,...response})});
    assert.throws(()=>h.pos.approveTab({id,tab}));
    assert.equal(h.pos.requests(t)[0].status,'posting');
    assert.throws(()=>h.pos.approveTab({id,tab:'ot_second'}));
  }
});

test('stock responses must belong to this receipt and inventory',()=>{
  const h=fixture(),inventory='stock_1234',id='product_01';
  const t=h.create({stock:{inventory,ids:[id]}}),c=h.pos.createCheckout(h.sale(t));
  h.markPaid(c.payment_hash);
  const q={checkout_id:c.id};
  h.pos.reconcile(q);
  for(const body of [{ok:false},[{id,inventory_id:'stock_other',quantity_in_stock:1}],
                     [{id:'wrong_item',inventory_id:inventory,quantity_in_stock:1}]]){
    h.host.request=()=>({statusCode:200,body:JSON.stringify(body)});
    assert.throws(()=>h.pos.applyStock(q));
  }
});
test('cashier proofs are one-use and bind operation, link, nonce and amount',async()=>{
  const {h,t,config,input}=counter();
  const {pinProof,authorizeWithdrawal}=await import('../ui/pin.js');
  const pin='10632549',link=t.cashier_link;
  const credential=await pinProof(pin,link);
  h.pos.configureAtm({...config,credential});
  const challenge=h.pos.atmChallenge({link});
  const body={link,...await authorizeWithdrawal(pin,link,123,challenge)};
  assert.equal(JSON.stringify(body).includes(pin),false);
  assert.equal(JSON.stringify(body).includes(credential),false);
  assert.equal(JSON.stringify([...h.rows]).includes(credential),false);
  assert.throws(()=>h.pos.issueAtm({...body,nonce:body.nonce+'x'}),/expired/);
  assert.throws(()=>h.pos.issueAtm({...body,amount:122}),/PIN/);
  assert.throws(()=>h.pos.issueAtm(body),/expired/);
  const stale=sign(h,{...input,pin:credential});
  h.clock+=91;
  assert.throws(()=>h.pos.issueAtm(stale),/expired/);
  const fresh={link,...await authorizeWithdrawal(pin,link,123,h.pos.atmChallenge({link}))};
  assert.equal(h.pos.issueAtm(fresh).amount,123);
  h.clock+=61;
  assert.throws(()=>h.pos.issueAtm(fresh),/expired/);
  const replacement=h.pos.atmChallenge({link});
  assert.notEqual(fresh.nonce,replacement.nonce);
  assert.throws(()=>h.pos.issueAtm({...fresh,nonce:replacement.nonce}),/PIN/);
});
