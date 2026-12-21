// Stretch the PIN outside the guest CPU budget. Core transports a credential
// tied to this particular staff link. The server salts it again before storage.
export async function pinProof(pin,link) {
  if(typeof pin!=='string'||!/^\d{8,12}$/.test(pin))throw Error('Use 8–12 digits for the ATM PIN.');
  if(!globalThis.crypto?.subtle)throw Error('ATM requires HTTPS or localhost.');
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',enc.encode(pin),'PBKDF2',false,['deriveBits']);
  const bytes=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',iterations:600000,salt:enc.encode('pos:atm:v1:'+link)},key,256);
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
