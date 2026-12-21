import {base64} from '@scure/base';
import {fail,text} from './domain.js';

const MAX_BYTES=256*1024;
const formats={
  'image/png':[137,80,78,71,13,10,26,10],
  'image/jpeg':[255,216,255]
};

export function importImage(host,input) {
  const url=text(input.url,'image URL',2048,true);
  // The host enforces approved origins, DNS, size limits and no redirect following.
  if (!/^https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?(?:[/?][^#]*)?$/i.test(url) ||
      /[\s\\\x00-\x1f\x7f]/.test(url)) fail('Use a public HTTPS image URL without credentials.');
  const response=host.httpRequest({url,method:'GET',headers:[['Accept','image/png, image/jpeg']],responseEncoding:'base64'});
  const types=response.headers.filter(([key])=>key.toLowerCase()==='content-type');
  const mimeType=types[0]?.[1].split(';')[0].trim().toLowerCase();
  if (response.statusCode!==200 || types.length!==1 || !Object.hasOwn(formats,mimeType)) fail('Expected a PNG or JPEG response.');
  if (response.body.length>4*Math.ceil(MAX_BYTES/3)) fail('Image exceeds 256 KiB.');
  let data;
  try { data=base64.decode(response.body); } catch { fail('Invalid image encoding.'); }
  if (data.length>MAX_BYTES || !formats[mimeType].every((v,i)=>data[i]===v)) fail('Invalid or oversized image.');
  const end=mimeType==='image/png'?[0,0,0,0,73,69,78,68,174,66,96,130]:[255,217];
  if (!end.every((byte,i)=>data[data.length-end.length+i]===byte)) fail('Incomplete image.');
  // A file can pass signature verification but fail decoding. Keep it private
  // until the core image processor has also produced a usable thumbnail.
  const name=mimeType==='image/png'?'PoS product.png':'PoS product.jpg';
  const {id}=host.uploadImage({name,mimeType,data,isPublic:false});
  const thumbnail=host.getThumbnail({id});
  if (!thumbnail.data.length || !Object.hasOwn(formats,thumbnail.mimeType)) {
    host.deleteImage({id});
    fail('Image decoding failed. Check the image and thumbnail settings.');
  }
  const asset=host.publishImage({id,isPublic:true});
  if (!asset.isPublic || asset.mimeType!==mimeType) fail('Image was not published.');
  return {asset_id:asset.id};
}

export function checkImages(host,products,prior) {
  const known=new Set(prior.map(p=>p.asset_id));
  for (const {asset_id:id} of products) {
    if (!id || known.has(id)) continue;
    // Core scopes metadata to the interactive account AND this extension.
    const asset=host.getImage({id});
    if (asset.id!==id || !asset.isPublic || !Object.hasOwn(formats,asset.mimeType)) fail('Select a published PoS image.');
    known.add(id);
  }
}

// All catalog writes and this export run under the same owner sync lock.
export function deleteImage(host,input) {
  const id=input.asset_id;
  if (typeof id!=='string' || !/^[0-9a-f]{32}$/.test(id)) fail('Invalid asset ID.');
  if (host.getImage({id}).id!==id) fail('Image unavailable.');
  // Keep each page below the host response limit, even with large catalogs.
  for (let offset=0;offset<50;offset+=5) {
    const {rows,total}=host.db.list('terminals',{},5,offset);
    if (total>50 || rows.length!==Math.min(5,total-offset)) fail('Could not verify image usage.');
    if (rows.some(t=>JSON.parse(t.data_json).products.some(p=>p.asset_id===id))) fail('An item still uses this image.');
    if (offset+rows.length===total) {
      if (!host.deleteImage({id}).ok) fail('Could not delete the image.');
      return {deleted:true};
    }
  }
  fail('Could not verify image usage.');
}
