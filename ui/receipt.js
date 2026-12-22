import {digits} from '../src/domain.js';

// Reset only the active cashier sale, once, after its saved attempt is cleared.
export function createCheckoutCompletion() {
  let completedId='',clearing=false;
  return async (checkout,{role,checkoutId,history},clear)=>{
    if(role!=='cashier' || history || !checkoutId || checkout?.id!==checkoutId || checkout.status!=='paid' || completedId===checkoutId || clearing)return false;
    clearing=true;
    try {
      if(!await clear())return false;
      completedId=checkoutId;
      return true;
    } finally {clearing=false;}
  };
}

export function receiptRate(checkout) {
  const {currency,exchange_rate:rate}=checkout.sale;
  if(checkout.method==='cash' || currency==='sat' || !Number.isFinite(rate) || rate<=0 || (checkout.method==='fiat' && checkout.business?.only_show_sats_on_bitcoin!==false))return '';
  return `Rate: ${rate.toLocaleString(undefined,{maximumFractionDigits:8})} sats/${currency}`;
}

export function currentFiatValue(checkout,rate) {
  if(checkout.status!=='paid' || !['lightning','onchain'].includes(checkout.method) || checkout.sale.currency==='sat' || !Number.isFinite(rate) || rate<=0 || !Number.isSafeInteger(checkout.amount_sat) || checkout.amount_sat<=0)return null;
  const value=Math.round(checkout.amount_sat/rate*10**digits(checkout.sale.currency));
  return Number.isSafeInteger(value) && value>=0 ? value : null;
}

// All checkout fields are text, including merchant details and customer notes.
function text(value) {
  return String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
}

export function receiptHtml(c,order,money,timestamp) {
  const {sale:s,business:b}=c;
  const price=value=>money(value,s.currency);
  const lines=[timestamp(c.created_at),c.terminal_name,`Payment: ${c.method} · ${c.status}`,
    b.name,b.address,b.vat_id?`VAT: ${b.vat_id}`:'',s.note];
  if(!order){
    lines.push(receiptRate(c),`Subtotal: ${price(s.subtotal_minor)}`,
      `Tax${s.tax_inclusive?' (included)':''}: ${price(s.tax_minor)}`,
      `Tip: ${price(s.tip_minor)}`,`Total: ${price(s.total_minor)}`);
    if(c.method==='lightning'||c.method==='onchain'||(c.method==='fiat'&&!b.only_show_sats_on_bitcoin))
      lines.push(`Bitcoin amount: ${c.amount_sat} sats`);
    if(c.onchain)lines.push(`Network: ${c.onchain.network}`,`Address: ${c.onchain.address}`);
  }
  const rows=s.items.map(item=>`<tr style="break-inside:avoid">
    <td>${text(item.title)}</td><td>${text(item.quantity)}</td>
    ${order?'':`<td>${text(price(item.price_minor))}</td>`}
    <td>${text(item.note)}</td></tr>`).join('');
  return `<div style="font-family:sans-serif;overflow-wrap:anywhere">
    <h1>${order?'Order':'Receipt'}</h1>
    ${lines.filter(Boolean).map(line=>`<div style="white-space:pre-wrap">${text(line)}</div>`).join('')}
    <table style="width:100%;margin-top:1em;text-align:left">
      <thead><tr><th>Item</th><th>Quantity</th>${order?'':'<th>Unit price</th>'}<th>Note</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
}
