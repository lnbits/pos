import {createRequire} from 'node:module';
import assert from 'node:assert/strict';

const {BASE_URL:base,ADMIN_TOKEN:token,CASHIER:cashier,LNBITS_CORE_PATH:core}=process.env;
const {chromium}=createRequire(core+'/package.json')('playwright');
assert.equal(new URL(base).hostname,'127.0.0.1');
const browser=await chromium.launch();
try {
  for (const width of [1440,390]) {
    for (const owner of [false,true]) {
      const context=await browser.newContext({viewport:{width,height:900}});
      if (owner) await context.addCookies([
        {name:'cookie_access_token',value:token,url:base},
        {name:'is_lnbits_user_authorized',value:'true',url:base}
      ]);
      await context.route('**/*',route=>new URL(route.request().url()).origin===base ? route.continue() : route.abort());
      const page=await context.newPage();
      page.setDefaultTimeout(20000);
      await page.addInitScript(()=>{if(window===window.top)localStorage.setItem('lnbits.disclaimerShown','true');});
      await page.goto(base+'/ext/pos'+(owner?'':'/terminal/'+cashier));
      const frame=page.frameLocator('iframe.wasm-extension-frame');
      const button=name=>frame.getByRole('button',{name,exact:true});
      const loaded=async selector=>{
        const element=frame.locator(selector).first();
        await element.waitFor({state:'visible'});
        assert.ok(await element.evaluate(async img=>{await img.decode();return img.naturalWidth>0;}));
      };
      if (owner) {
        await button('Items for Upgrade').click();
        await button('Edit Coffee').click();
        await loaded('.item-dialog img');
        await button('Remove image').click();
        assert.equal(await frame.locator('.item-dialog img').count(),0);
        await frame.getByLabel('HTTPS image URL').fill('https://photos.example.org/latte.png');
        await button('Import public image').click();
        await loaded('.item-dialog img');
        await button('Update Item').click();
        await frame.locator('.q-card').filter({hasText:'Items saved. Delete the removed image'}).getByRole('button',{name:'Cancel'}).click();
        await frame.locator('.item-dialog').waitFor({state:'hidden'});
      } else {
        await loaded('.product-grid img');
        await button('List view').click();
        await loaded('.q-item img');
        await button('Grid view').click();
        await loaded('.product-grid img');
      }
      assert.ok(await frame.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Overflow at '+width);
      await context.close();
    }
  }
} finally { await browser.close(); }
