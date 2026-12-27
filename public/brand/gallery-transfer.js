(() => {
  const partSize = 2 ** 21;
  async function upload(request, persona_id, filename, source, progress = () => {}) {
    const blob = source instanceof Blob ? source : await (await fetch(source.startsWith('data:') ? source : 'data:application/octet-stream;base64,' + source)).blob();
    if (!blob.size || blob.size > 64 * 1024 * 1024) throw Error('Selecione um arquivo de até 64 MB.');
    const transfer = crypto.randomUUID();
    const count = Math.ceil(blob.size / partSize);
    for (let index=0; index<count; index++) {
      progress(index+1,count);
      const file_base64 = await new Promise((resolve,reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error);
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.readAsDataURL(blob.slice(index*partSize,(index+1)*partSize));
      });
      const res = await request('/api/orchestrator_proxy',{method:'POST',redirect:'error',signal:AbortSignal.timeout(45000),
        headers:{'Content-Type':'application/json'},body:JSON.stringify({endpoint:'/api/phone/upload_media',
        persona_id,filename,file_base64,transfer,index,total:blob.size})});
      const result = await res.json().catch(()=>null);
      if (!res.ok || result?.code!==0 || result.complete!==(index===count-1))
        throw Error('Envio não confirmado. Verifique se o Android já iniciou e tente novamente.');
    }
  }
  async function preview(request,path) {
    const chunks=[];
    let size,mime;
    for(let part=0;part<32;part++){
      const response=await request('/api/orchestrator_proxy?path='+encodeURIComponent(path+'&part='+part));
      if(!response.ok) throw Error('Prévia indisponível');
      const data=await response.json();
      if(!part){size=data.size;mime=data.mime;}
      if(size!==data.size || mime!==data.mime) throw Error('Arquivo alterado');
      const raw=atob(data.chunk);
      if(raw.length!==Math.min(partSize,size-part*partSize)) throw Error('Arquivo incompleto');
      const bytes=new Uint8Array(raw.length);
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
      chunks.push(bytes);
      if((part+1)*partSize>=size)return URL.createObjectURL(new Blob(chunks,{type:mime}));
    }
    throw Error('Prévia indisponível');
  }
  window.galleryTransfer = {upload,preview};
})();
