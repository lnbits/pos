import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixture.mjs';

function counter(){
  const h=fixture(),t=h.create({remote_enabled:true,tabs_enabled:true});
  const config={id:t.id,pin:'a'.repeat(64),limit_sat:200,interval:60,origin:'https://example.com'};
  h.pos.configureAtm(config);
  const input={link:t.cashier_link,pin:config.pin,amount:123};
  h.host.valid=()=>true;
  h.host.decode=()=>({paymentHash:'b'.repeat(64),amountMsat:123000n,expiresAt:BigInt(h.clock+3600)});
  return {h,t,config,input};
}
test('ATM rejects display, wrong PIN, over-limit amounts and guessing',()=>{
  const {h,t,input}=counter();
  assert.throws(()=>h.pos.issueAtm({...input,link:t.display_link}));
  assert.throws(()=>h.pos.issueAtm({...input,amount:201}));
  assert.equal(JSON.stringify([...h.rows]).includes(input.pin),false);
  for(let i=0;i<5;i++)assert.throws(()=>h.pos.issueAtm({...input,pin:'0'.repeat(64)}),/Invalid ATM PIN/);
  assert.throws(()=>h.pos.issueAtm(input),/locked/);
  h.clock+=901;
  const voucher=h.pos.issueAtm(input);
  assert.equal(voucher.status,'issued');
  assert.throws(()=>h.pos.issueAtm(input),/cooldown/);
  assert.equal(JSON.stringify(h.pos.getTerminal({link:t.cashier_link})).includes('digest'),false);
});
test('ATM rejects changed challenge, mismatched amount, reused invoice and voucher',()=>{
  const {h,input}=counter();
  const {id}=h.pos.issueAtm(input);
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
  const next=h.pos.issueAtm(input);
  assert.throws(()=>h.pos.redeem({id:next.id,k1:h.pos.offer(next).k1,pr:'lnbc'}),/already/);
  assert.equal(h.payments.length,1);
});
test('ATM expires and fails closed on uncertain payments and rotation',()=>{
  const {h,t,input}=counter();
  let v=h.pos.issueAtm(input);
  h.clock+=181;
  assert.throws(()=>h.pos.offer(v));
  v=h.pos.issueAtm(input);
  const q={id:v.id,k1:h.pos.offer(v).k1,pr:'lnbc'};
  h.payThrows=true;
  assert.throws(()=>h.pos.redeem(q));
  assert.throws(()=>h.pos.redeem(q));
  assert.equal(h.pos.atmStatus({...input,id:v.id}).status,'review');
  h.clock+=61;
  v=h.pos.issueAtm(input);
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
    return {statusCode:200,body:JSON.stringify(path==='/inventories'?[{id:inventory,currency:'sat'}]:{total:2,data:[{id,name:'Tea',price:100},{id:'stock_hidden',price:100,is_approved:false}]})};
  };
  assert.deepEqual(h.pos.catalog({id:t.id,inventory}).products.map(x=>x.id),[id]);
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
    if(method==='GET')return {statusCode:200,body:'{"currency":"sats"}'};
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
