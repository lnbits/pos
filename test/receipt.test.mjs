import test from 'node:test';
import assert from 'node:assert/strict';
import {createCheckoutCompletion,receiptRate,currentFiatValue,receiptHtml} from '../ui/receipt.js';

const context={role:'cashier',checkoutId:'sale_12345',history:false};
const receipt={id:context.checkoutId,status:'paid',method:'lightning',amount_sat:2500,sale:{currency:'USD',exchange_rate:1000},business:{only_show_sats_on_bitcoin:true}};

test('only a paid active cashier checkout clears the cart, once',async()=>{
  const complete=createCheckoutCompletion();let cleared=0;
  const clear=async()=>{cleared++;return true;};
  for(const status of ['creating','pending','failed'])assert.equal(await complete({...receipt,status},context,clear),false);
  for(const change of [{role:'display'},{role:undefined},{history:true},{checkoutId:''},{checkoutId:'sale_other'}])assert.equal(await complete(receipt,{...context,...change},clear),false);
  assert.equal(await complete(null,context,clear),false);
  assert.equal(cleared,0);
  assert.equal(await complete(receipt,context,clear),true);
  assert.equal(await complete({...receipt},{...context},clear),false);
  assert.equal(cleared,1);
  assert.equal(await complete({...receipt,id:'sale_67890'},{...context,checkoutId:'sale_67890'},clear),true);
  assert.equal(cleared,2);
});

test('failed session cleanup can be retried and overlapping polls cannot clear twice',async()=>{
  const complete=createCheckoutCompletion();
  assert.equal(await complete(receipt,context,async()=>false),false);
  await assert.rejects(complete(receipt,context,async()=>{throw Error('Storage unavailable');}));
  let finish;const pending=complete(receipt,context,()=>new Promise(resolve=>{finish=resolve;}));
  assert.equal(await complete(receipt,context,()=>assert.fail('Duplicate cleanup')),false);
  finish(true);assert.equal(await pending,true);
  assert.equal(await complete(receipt,context,()=>assert.fail('Repeated cleanup')),false);
});

test('receipts use the original rate and respect fiat Bitcoin-detail settings',()=>{
  assert.match(receiptRate(receipt),/sats\/USD$/);
  assert.equal(receiptRate({...receipt,method:'fiat'}),'');
  assert.match(receiptRate({...receipt,method:'fiat',business:{only_show_sats_on_bitcoin:false}}),/sats\/USD$/);
  for(const rate of [undefined,null,0,-1,Infinity,NaN])assert.equal(receiptRate({...receipt,sale:{currency:'USD',exchange_rate:rate}}),'');
  assert.equal(receiptRate({...receipt,sale:{currency:'sat',exchange_rate:1}}),'');
});

test('history values Bitcoin at the current rate without changing sale data',()=>{
  assert.equal(currentFiatValue(receipt,2000),125);
  assert.equal(currentFiatValue({...receipt,method:'onchain'},2000),125);
  assert.equal(receipt.sale.exchange_rate,1000);
  assert.equal(currentFiatValue({...receipt,sale:{currency:'JPY'}},2000),1);
  assert.equal(currentFiatValue({...receipt,sale:{currency:'KWD'}},2000),1250);
  for(const change of [{method:'fiat'},{status:'pending'},{amount_sat:undefined},{amount_sat:0},{sale:{currency:'sat'}}])assert.equal(currentFiatValue({...receipt,...change},2000),null);
  for(const rate of [undefined,0,-1,Infinity,NaN])assert.equal(currentFiatValue(receipt,rate),null);
});

const saleForPrint={
  ...receipt,terminal_name:'Counter',created_at:100,
  business:{...receipt.business,name:'A & B',address:'Main St',vat_id:'123'},
  sale:{...receipt.sale,note:'<img src=x>',tax_inclusive:true,subtotal_minor:500,
    tax_minor:50,tip_minor:25,total_minor:525,
    items:[{title:'Tea <large>',quantity:2,price_minor:250,note:'</td><script>1</script>'}]}
};
const print=(sale,order=false)=>receiptHtml(sale,order,(value,currency)=>
  (value/100).toFixed(2)+' '+currency,time=>'time '+time);

test('receipt HTML preserves amounts, tax, exchange rate and on-chain payment details',()=>{
  const html=print({...saleForPrint,method:'onchain',onchain:{network:'regtest',address:'bcrt1test'}});
  for(const field of ['Receipt','time 100','Counter','A &amp; B','Main St','VAT: 123',
    'Rate:','Subtotal: 5.00 USD','Tax (included): 0.50 USD','Tip: 0.25 USD','Total: 5.25 USD',
    'Bitcoin amount: 2500 sats','Network: regtest','Address: bcrt1test','Unit price','2.50 USD'])
    assert.ok(html.includes(field),field);
  const fiat=print({...saleForPrint,method:'fiat'});
  assert.doesNotMatch(fiat,/Bitcoin amount|Rate:/);
});

test('both layouts escape sale text and the order slip omits all prices',()=>{
  for(const html of [print(saleForPrint),print(saleForPrint,true)]){
    assert.match(html,/Tea &lt;large&gt;/);
    assert.match(html,/&lt;img src=x&gt;/);
    assert.match(html,/&lt;\/td&gt;&lt;script&gt;/);
    assert.doesNotMatch(html,/<img|<script/);
  }
  const order=print(saleForPrint,true);
  assert.match(order,/<h1>Order<\/h1>/);
  assert.match(order,/<td>2<\/td>/);
  assert.doesNotMatch(order,/price|Subtotal|Tax|Rate:|Total:|Tip:|USD|sats/);
});

test('cash receipts show the collected currency without a Bitcoin equivalent',()=>{
  const cash={...receipt,method:'cash',amount_sat:null,business:{only_show_sats_on_bitcoin:false},sale:{...receipt.sale,total_minor:600,items:[]}};
  const html=receiptHtml(cash,false,value=>String(value/100)+' USD',()=>'-');
  assert.match(html,/Total: 6 USD/);
  assert.doesNotMatch(html,/sats|Bitcoin amount|Rate:/);
  assert.equal(currentFiatValue(cash,2000),null);
});
