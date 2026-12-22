import {validateInvoice,decodeInvoice} from 'lnbits:extension/utils-lightning';
import {upload as uploadImage,getThumbnail,update as publishImage,get as getImage,delete as removeAsset} from 'lnbits:extension/assets';
import {httpRequest,storageStartTransaction,storageCommitTransaction,storageRollbackTransaction,extensionApiRequest,storageGet,storageSet,storageDelete,storageGetPaginated,createInvoicePublic,invoiceStatus,refreshPayment,recordCashPayment,createFiatInvoicePublic,listFiatProviders,listUserWallets,payInvoice,payLnurl,websocketPublish,randomId,now} from 'lnbits:extension/host';
import {listCurrencies,rate} from 'lnbits:extension/utils-currencies';
import {reserveAddressPublic,paymentStatus} from 'lnbits:extension/onchain';
import {createPos,invoke} from './pos.js';

let txId;
const pos=createPos({
  httpRequest,uploadImage,getThumbnail,publishImage,getImage,deleteImage:removeAsset,
  valid:bolt11=>validateInvoice({bolt11}).valid,
  decode:bolt11=>decodeInvoice({bolt11}),
  request:extensionApiRequest,
  db:{
    transaction(action) {
      const tx=storageStartTransaction();
      txId=tx.txId;
      let value;
      try {
        value=action();
      } catch(error) {
        storageRollbackTransaction(tx);
        throw error;
      } finally {
        txId=undefined;
      }
      if(!storageCommitTransaction(tx).ok)throw Error('Storage commit unavailable');
      return value;
    },
    get(table,id) { const value=storageGet({table,id,txId}).dataJson; return value ? JSON.parse(value) : null; },
    set(table,row) { if(!storageSet({table,txId,dataJson:JSON.stringify(row)}).ok)throw Error('Storage unavailable'); },
    delete(table,id) { if(!storageDelete({table,id,txId}).ok)throw Error('Storage unavailable'); },
    list(table,filters,limit,offset) {
      const page=storageGetPaginated({table,txId,filtersJson:JSON.stringify(filters),search:'',searchFields:[],sortBy:table==='checkouts' ? 'created_at' : table==='vouchers' ? 'expires' : 'id',descending:true,limit,offset});
      return {rows:JSON.parse(page.rowsJson),total:Number(page.total)};
    }
  },
  id:prefix=>randomId({prefix}).id,
  now:()=>Number(now().timestamp),
  wallets:()=>listUserWallets({walletType:undefined}).wallets.map(w=>({id:w.id,name:w.name,currency:w.currency,wallet_type:w.walletType,onchain_network:w.onchainNetwork,receiving_ready:w.receivingReady})),
  currencies:()=>listCurrencies().currencies,
  providers:()=>listFiatProviders().providers,
  rate:currency=>rate({currency}),
  reserveAddress:(sourceId,checkoutId)=>reserveAddressPublic({table:'checkouts',sourceId,checkoutId}),
  onchainStatus:(walletId,sourceId,checkoutId,address,statusToken)=>paymentStatus({walletId,sourceId,checkoutId,address,statusToken}),
  invoice:(sourceId,amount,currency,memo)=>createInvoicePublic({sourceId,amount,currency,memo,extra:[],descriptionHash:undefined,unhashedDescription:undefined}),
  invoiceStatus:(paymentHash,sourceId)=>invoiceStatus({paymentHash,sourceId}),
  refreshPayment:(walletId,checkingId)=>refreshPayment({walletId,checkingId}),
  recordCashPayment,
  fiatInvoice:(sourceId,amount,currency,memo)=>createFiatInvoicePublic({sourceId,amount,currency,memo}),
  payInvoice:(walletId,paymentRequest,maxSat,description)=>payInvoice({walletId,paymentRequest,maxSat:BigInt(maxSat),description,extra:[]}),
  payLnurl:(walletId,lnurl,amount)=>payLnurl({walletId,lnurl,amount,currency:'sat',description:'PoS revenue share',comment:undefined,maxSat:BigInt(amount),extra:[],fetchOnly:false}),
  publish:(itemId,data)=>websocketPublish({itemId,dataJson:JSON.stringify(data)})
});

export const importImage = json=>invoke(pos,'importImage',json);
export const deleteImage = json=>invoke(pos,'deleteImage',json);
export const metadata = json=>invoke(pos,'metadata',json);
export const listTerminals = json=>invoke(pos,'listTerminals',json);
export const terminalSettings = json=>invoke(pos,'terminalSettings',json);
export const saveTerminal = json=>invoke(pos,'saveTerminal',json);
export const disableTerminal = json=>invoke(pos,'disableTerminal',json);
export const deleteTerminal = json=>invoke(pos,'deleteTerminal',json);
export const rotateLinks = json=>invoke(pos,'rotateLinks',json);
export const getTerminal = json=>invoke(pos,'getTerminal',json);
export const createCheckout = json=>invoke(pos,'createCheckout',json);
export const checkoutStatus = json=>invoke(pos,'checkoutStatus',json);
export const publicHistory = json=>invoke(pos,'publicHistory',json);
export const historyRate = json=>invoke(pos,'historyRate',json);
export const salesRate = json=>invoke(pos,'salesRate',json);
export const saleReceipt = json=>invoke(pos,'saleReceipt',json);
export const sales = json=>invoke(pos,'sales',json);
export const recordCash = json=>invoke(pos,'recordCash',json);
export const reconcile = json=>invoke(pos,'reconcile',json);
export const recordPayment = json=>invoke(pos,'recordPayment',json);

function protocol(method,json) {
  const result=JSON.parse(invoke(pos,method,json));
  return JSON.stringify({status:200,headers:{'cache-control':'private, no-store'},
    body:result.ok?result.data:{status:'ERROR',reason:result.error}});
}
export const manifest = json=>JSON.stringify(JSON.parse(invoke(pos,'manifest',json)).data||{});
export const configureAtm = json=>invoke(pos,'configureAtm',json);
export const atmChallenge = json=>invoke(pos,'atmChallenge',json);
export const issueAtm = json=>invoke(pos,'issueAtm',json);
export const atmStatus = json=>invoke(pos,'atmStatus',json);
export const atmHistory = json=>invoke(pos,'atmHistory',json);
export const offer = json=>protocol('offer',json);
export const redeem = json=>protocol('redeem',json);
export const inventories = json=>invoke(pos,'inventories',json);
export const catalog = json=>invoke(pos,'catalog',json);
export const applyStock = json=>invoke(pos,'applyStock',json);
export const requestTab = json=>invoke(pos,'requestTab',json);
export const requests = json=>invoke(pos,'requests',json);
export const tabs = json=>invoke(pos,'tabs',json);
export const approveTab = json=>invoke(pos,'approveTab',json);
