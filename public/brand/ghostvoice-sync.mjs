// MediaBunny 1.24.1: https://github.com/Vanilagy/mediabunny/tree/v1.24.1 (MPL-2.0)
import {Input,ALL_FORMATS,BlobSource,Output,Mp4OutputFormat,BufferTarget,AudioBufferSource,EncodedVideoPacketSource,EncodedPacketSink} from '../vendor/mediabunny-1.24.1.mjs';

// Estimate speech windows in 20 ms blocks, suppressing low-frequency music.
function activity(buffer) {
  const x=buffer.getChannelData(0), n=Math.round(buffer.sampleRate*.02), levels=[];
  for(let i=0;i<x.length;i+=n) {
    let power=0;
    for(let j=i+1;j<Math.min(x.length,i+n);j++) power+=(x[j]-x[j-1])**2;
    levels.push(10*Math.log10(power/n+1e-12));
  }
  const sorted=[...levels].sort((a,b)=>a-b);
  const peak=sorted[Math.floor(sorted.length*.94)];
  if(peak<-85) return null;
  const threshold=Math.min(peak-6,Math.max(peak-21,sorted[Math.floor(sorted.length*.12)]+8));
  const frames=levels.flatMap((v,i)=>v>threshold?[i]:[]);
  if(frames.length<4) return null;
  const start=frames[0]*.02,end=(frames.at(-1)+1)*.02;
  let gap=0,split=0;
  for(let i=1;i<frames.length;i++) {
    const a=frames[i-1],b=frames[i];
    if(a*.02-start>.25 && end-b*.02>.25 && b-a>gap) {
      gap=b-a;split=(a+b+1)*.01;
    }
  }
  return {start,end,split,gap:gap*.02};
}

function align(voice,guide,duration,offsetMs) {
  const rate=voice.sampleRate, out=new AudioBuffer({length:Math.round(rate*duration),sampleRate:rate,numberOfChannels:1});
  const a=activity(voice),b=guide&&activity(guide);
  if(!a || a.end-a.start>duration+.02) throw Error('A fala está vazia ou é maior que a cena.');
  const windows=[];
  // Shift whole phrases in silence. Never resample the voice to fit a shot.
  const shift=Math.max(-a.start,Math.min((b?.start??a.start)-a.start,duration-a.end));
  if(b && a.gap>=.14 && b.gap>=.25 && b.gap>a.gap && b.end-a.end>shift &&
     a.split+shift<b.split && a.split+b.end-a.end>b.split-.12) {
    windows.push([0,a.split,shift],[a.split,voice.duration,Math.min(b.end,duration)-a.end]);
  } else windows.push([0,voice.duration,shift]);
  // Keep both boundaries within the scene, including the encoder lead-in.
  const correction=Math.max(-a.start-windows[0][2],Math.min(duration-a.end-windows.at(-1)[2],offsetMs/1000));
  for(const window of windows) window[2]+=correction;
  for(const [from,to,delta] of windows) {
    const offset=Math.round(delta*rate);
    const lo=Math.max(0,-offset,Math.round(from*rate));
    const hi=Math.min(out.length-offset,Math.round(to*rate));
    for(let c=0;c<voice.numberOfChannels;c++){
      const src=voice.getChannelData(c), dst=out.getChannelData(0);
      for(let i=lo;i<hi;i++) dst[i+offset]+=src[i]/voice.numberOfChannels;
    }
  }
  return {out,windows};
}

export async function syncVoice(url,file,offsetMs=0) {
  const response=await fetch(url,{signal:AbortSignal.timeout(60000)});
  if(!response.ok) throw Error('MP4 indisponível');
  const original=await response.blob();
  const input=new Input({formats:ALL_FORMATS,source:new BlobSource(original)});
  const track=await input.getPrimaryVideoTrack();
  if(!track) throw Error('Vídeo ausente');
  const ctx=new OfflineAudioContext(1,1,48000);
  const voice=await ctx.decodeAudioData(await file.arrayBuffer());
  const guide=await ctx.decodeAudioData(await original.arrayBuffer()).catch(()=>null);
  const {out,windows}=align(voice,guide,await track.computeDuration(),offsetMs);
  const target=new BufferTarget(),output=new Output({format:new Mp4OutputFormat(),target});
  const video=new EncodedVideoPacketSource(track.codec);
  const audio=new AudioBufferSource({codec:'aac',bitrate:128000});
  output.addVideoTrack(video,{rotation:track.rotation});
  output.addAudioTrack(audio);
  await output.start();
  const decoderConfig=await track.getDecoderConfig();
  await Promise.all([audio.add(out).then(()=>audio.close()),(async()=>{
    for await(const packet of new EncodedPacketSink(track).packets()) await video.add(packet,{decoderConfig});
    video.close();
  })()]);
  await output.finalize();
  return {blob:new Blob([target.buffer],{type:'video/mp4'}),windows,aligned:!!guide};
}
