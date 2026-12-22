import {createRequire} from 'node:module';
import assert from 'node:assert/strict';

const {BASE_URL:base,ADMIN_TOKEN:token,CASHIER:cashier,LNBITS_CORE_PATH:core}=process.env;
const {chromium}=createRequire(core+'/package.json')('playwright');
assert.equal(new URL(base).hostname,'127.0.0.1');
const browser=await chromium.launch();
async function openFrame(width,owner) {
  const context=await browser.newContext({viewport:{width,height:900}});
  if(owner)await context.addCookies([
    {name:'cookie_access_token',value:token,url:base},
    {name:'is_lnbits_user_authorized',value:'true',url:base}
  ]);
  await context.route('**/*',route=>new URL(route.request().url()).origin===base ? route.continue() : route.abort());
  const page=await context.newPage();
  page.setDefaultTimeout(20000);
  await page.addInitScript(()=>{if(window===window.top)localStorage.setItem('lnbits.disclaimerShown','true');});
  await page.goto(base+'/ext/pos'+(owner?'':'/terminal/'+cashier));
  return {context,page,frame:page.frameLocator('iframe.wasm-extension-frame')};
}

const button=(root,name)=>root.getByRole('button',{name,exact:true});
try {
  for(const width of [1440,390]) {
    const confirm=width===1440;
    const staff=await openFrame(width,false);
    await button(staff.frame,'Add Coffee').click();
    if(width===390)await button(staff.frame,'Checkout').click();
    await button(staff.frame,'Cash').click();
    await button(staff.frame,'No, thanks').click();
    await staff.frame.getByText('Waiting for the owner to confirm cash in All sales.').waitFor();
    const ref=await staff.frame.getByText(/^Cash #[a-zA-Z0-9_-]{8}$/).innerText();
    for(const label of ['Review cash','Record cash','Copy URL','Copy invoice'])
      assert.equal(await button(staff.frame,label).count(),0);
    if(confirm) {
      await staff.page.reload();
      await button(staff.frame,'Check / retry').click();
      await staff.frame.getByText(ref,{exact:true}).waitFor();
    }
    const owner=await openFrame(width,true);
    await button(owner.frame,'All sales').click();
    const row=owner.frame.locator('tbody tr').filter({hasText:ref.slice(-9)});
    await button(row,'Review cash').click();
    const choice=owner.frame.locator('.q-dialog').filter({hasText:'Match the reference'});
    await choice.getByText(ref,{exact:true}).waitFor();
    await choice.getByText('6.00 EUR',{exact:true}).waitFor();
    await choice.getByText('1 × Coffee',{exact:true}).waitFor();
    assert.ok(await choice.locator('.q-card').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await button(choice,confirm?'Record cash':'Reject request').click();
    await row.getByText(confirm?'paid':'failed',{exact:true}).waitFor();
    assert.equal(await button(row,'Review cash').count(),0);
    assert.equal(await button(row,'Orderdesk').count(),0);
    await staff.frame.getByText(confirm?'Payment received. Ready for the next sale.':'Payment expired or failed').waitFor();
    for(const {frame,context} of [owner,staff]) {
      assert.ok(await frame.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await context.close();
    }
    console.log('Verified owner and cashier cash flow at width',width);
  }
} finally { await browser.close(); }
