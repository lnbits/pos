import {h,ref,watch} from 'vue';

// The LNbits sandbox permits data images and canvas, but not remote image URLs.
export function productImage(bridge) {
  return {
    props:{product:{type:Object,required:true}},
    setup(props) {
      const preview=ref('');
      watch(()=>[props.product.asset_id,props.product.image],async ([assetId,inline],_,onCleanup)=>{
        let current=true;
        onCleanup(()=>{current=false;});
        preview.value='';
        if (!assetId) {
          if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(inline)) preview.value=inline;
          return;
        }
        try {
          let blob=await bridge.request('assets.get_thumbnail',{assetId});
          if (!blob?.size) blob=await bridge.request('assets.get_data',{assetId});
          if (!current || !blob?.size || blob.size>262144 || !['image/png','image/jpeg'].includes(blob.type)) return;
          const reader=new FileReader();
          reader.onload=()=>{if(current)preview.value=reader.result;};
          reader.readAsDataURL(blob);
        } catch { /* Missing, private or revoked asset. Keep the placeholder. */ }
      },{immediate:true});
      return ()=>preview.value ? h('img',{src:preview.value,alt:'',onError:()=>{preview.value='';}}) :
        h('span',{class:'material-icons text-grey', 'aria-hidden':true},'sell');
    }
  };
}
