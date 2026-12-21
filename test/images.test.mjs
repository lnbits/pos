import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixture.mjs';

const url='https://images.example.org/pastry.png';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const response={statusCode:200,headers:[['Content-Type','image/png']],body:png.toString('base64')};

function catalog(){
  const h=fixture(),photos=new Map();
  h.host.httpRequest=request=>{
    assert.equal(request.responseEncoding,'base64');
    assert.equal(request.method,'GET');
    assert.equal(request.url,url);
    return response;
  };
  h.host.uploadImage=({data,isPublic,mimeType})=>{
    assert.deepEqual(Buffer.from(data),png);
    assert.equal(isPublic,false);
    const id=h.host.id('');
    const asset={id,owner:h.owner,isPublic,mimeType};
    photos.set(id,asset);
    return asset;
  };
  h.host.getThumbnail=()=>({mimeType:'image/png',data:png});
  h.host.publishImage=({id,isPublic})=>Object.assign(h.host.getImage({id}),{isPublic});
  h.host.getImage=({id})=>{
    const row=photos.get(id);
    if(!row||row.owner!==h.owner)throw Error('Asset not found');
    return row;
  };
  h.host.deleteImage=({id})=>({ok:photos.delete(id)});
  h.items=image=>[{...h.input().products[0],...image}];
  return {h,photos};
}

test('approved import stores only an ID, preserving legacy inline photos',()=>{
  const {h}=catalog();
  const image=h.pos.importImage({url});
  const t=h.create({products:h.items(image)});
  const publicView=h.pos.getTerminal({link:t.cashier_link});
  assert.equal(publicView.products[0].asset_id,image.asset_id);
  assert.ok(!JSON.stringify(t).includes(url));
  const inline='data:image/png;base64,'+response.body;
  assert.equal(h.create({products:h.items({image:inline})}).products[0].image,inline);
  assert.throws(()=>h.create({products:h.items({...image,image:inline})}));
});

test('reject invalid destinations, redirects, oversized and disguised payloads before upload',()=>{
  const {h,photos}=catalog();
  let requests=0;
  h.host.httpRequest=()=>{requests++;return response;};
  for (const bad of ['file:///tmp/x','http://img.example.org','https://user:pass@example.org','https://example.org/#foo','https://host\\@example.org']) {
    assert.throws(()=>h.pos.importImage({url:bad}));
  }
  assert.equal(requests,0);
  for (const mismatch of [{statusCode:302},{body:'invalid'},{body:Buffer.from('<svg>').toString('base64')},
    {body:Buffer.concat([png,Buffer.alloc(262144)]).toString('base64')},
    {headers:[['content-type','image/jpeg']]},{headers:[['Content-Type','image/svg+xml']]},{headers:[]}]){
    h.host.httpRequest=()=>({...response,...mismatch});
    assert.throws(()=>h.pos.importImage({url}));
  }
  h.host.httpRequest=()=>response;
  h.host.getThumbnail=()=>({mimeType:'application/octet-stream',data:new Uint8Array()});
  assert.throws(()=>h.pos.importImage({url}),/decoding failed/);
  assert.equal(photos.size,0);
});

test('owners cannot attach or delete another account’s assets, including public photos',()=>{
  const {h,photos}=catalog();
  const image=h.pos.importImage({url});
  h.owner='bob';
  assert.throws(()=>h.create({products:h.items(image)}),/Asset not found/);
  assert.throws(()=>h.pos.deleteImage(image),/Asset not found/);
  h.owner='alice';
  photos.get(image.asset_id).isPublic=false;
  assert.throws(()=>h.create({products:h.items(image)}),/published/);
});

test('detaching and replacing leave shared images intact across paginated and disabled terminals',()=>{
  const {h,photos}=catalog();
  const original=h.pos.importImage({url}),other=h.pos.importImage({url});
  const first=h.create({products:h.items(original)});
  for(let i=0;i<6;i++)h.create();
  const last=h.create({products:h.items(original)});
  h.pos.disableTerminal({id:last.id});
  h.pos.saveTerminal({...first,products:h.items(other)});
  assert.throws(()=>h.pos.deleteImage(original),/still uses/);
  assert.ok(photos.has(original.asset_id));
  h.pos.saveTerminal({...last,products:h.items({})});
  assert.ok(h.pos.deleteImage(original).deleted);
  assert.equal(photos.size,1);
  assert.throws(()=>h.pos.deleteImage(other),/still uses/);
});
