var C=[
{n:"Aether",b:"CSE 1 + AI & DS",s:"Built a mind out of salvaged circuits and trusts it more than anyone.",c:"#e0344a",p:"M65 8 L118 40 L118 90 L65 122 L12 90 L12 40 Z M65 30 L65 100 M40 55 L90 55"},
{n:"Sentinel",b:"CSE 2",s:"Never loses a plan. Has never shown anyone the full one.",c:"#2f6df6",p:"M65 8 L118 30 L105 100 L65 122 L25 100 L12 30 Z M65 30 L65 90"},
{n:"Tempest",b:"ECE + VLSI",s:"Hears every frequency in the city and answers the loud ones first.",c:"#2bb5ff",p:"M75 8 L30 70 L62 70 L48 122 L100 52 L68 52 Z"},
{n:"Phantom",b:"Electrical Engineering",s:"Works the grid from inside the wires. Nobody has seen the switch flip.",c:"#9b5cff",p:"M65 10 A55 55 0 1 1 64 10 M65 35 A30 30 0 1 0 66 35"},
{n:"Titan",b:"Mechanical + Applied Sciences + Civil",s:"Builds the bridge, then stands on it while others cross.",c:"#22c58b",p:"M10 110 L65 14 L120 110 Z M38 110 L65 62 L92 110"},
{n:"Oracle",b:"M.Tech + MCA",s:"Reads the proof before the problem is posed.",c:"#a55bff",p:"M10 65 Q65 5 120 65 Q65 125 10 65 Z M65 45 A20 20 0 1 0 66 45"}];
var $=function(i){return document.getElementById(i)},root=document.documentElement;
var track=$("track");
track.insertAdjacentHTML("beforeend",C.map(function(x){return '<div class="pan" style="--c:'+x.c+'"><svg viewBox="0 0 130 130" role="img" aria-label="'+x.n+' insignia"><path d="'+x.p+'" fill="none" stroke="'+x.c+'" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/></svg><div><h3>'+x.n+'</h3><b>'+x.b+'</b><p>'+x.s+'</p></div></div>'}).join(""));
$("dots").innerHTML=C.map(function(x){return '<i style="--c:'+x.c+'"></i>'}).join("");
var chs=[].slice.call(document.querySelectorAll(".ch")),dots=[].slice.call($("dots").children);
var v=$("v"),story=$("story"),champs=$("champs"),bar=$("bar"),cue=$("cue");
var tgt=0,cur=0,dur=1,ready=false,lastT=-1,running=false,lastDi=-1,lastBar=-1,lastCue=-1,lastTrack="",lastPi=-1;
var chLast=[],geo={};
// Measure the page once (and on resize) instead of asking the browser for layout every frame.
function measure(){
  var sy=scrollY;
  function m(el){var r=el.getBoundingClientRect();return {top:r.top+sy,range:Math.max(1,r.height-innerHeight)}}
  geo.story=m(story);geo.champs=m(champs);geo.max=Math.max(1,document.documentElement.scrollHeight-innerHeight);geo.w=innerWidth;
}
function prog(g){return Math.min(1,Math.max(0,(scrollY-g.top)/g.range))}
function ease(t){return t<.5?2*t*t:1-Math.pow(-2*t+2,2)/2}
function frame(){
  tgt=prog(geo.story);
  cur+=(tgt-cur)*0.14; if(Math.abs(tgt-cur)<.0003)cur=tgt;
  // Only ask the video for a new frame when the last seek has finished; queued seeks are what makes scrubbing stutter.
  if(ready&&!v.seeking){var t=cur*(dur-.05);if(Math.abs(t-lastT)>.02){v.currentTime=t;lastT=t}}
  for(var i=0;i<chs.length;i++){
    var c=chs[i],s=+c.dataset.s,e=+c.dataset.e,w=(e-s),f=.22,o=0,y=40;
    if(cur>=s&&cur<=e){var k=(cur-s)/w; o=k<f?k/f:(k>1-f?(1-k)/f:1); o=Math.min(1,Math.max(0,o)); y=(1-ease(Math.min(1,k/f)))*40; if(k>1-f)y=-(1-(1-k)/f)*30}
    o=Math.round(o*100)/100;y=Math.round(y);
    var key=o+"|"+y; if(chLast[i]!==key){chLast[i]=key;c.style.opacity=o;c.style.transform="translate3d(0,"+y+"px,0)"}
  }
  var di=Math.min(5,Math.floor(cur*6));
  if(di!==lastDi){lastDi=di;dots.forEach(function(d,i){d.className=i===di?"on":""});root.style.setProperty("--a",C[di].c)}
  var cu=Math.max(0,Math.round((1-cur*12)*100)/100); if(cu!==lastCue){lastCue=cu;cue.style.opacity=cu}
  var cp=prog(geo.champs),tr="translate3d("+Math.round(-cp*(track.children.length-1)*geo.w)+"px,0,0)";
  if(tr!==lastTrack){lastTrack=tr;track.style.transform=tr}
  if(cp>0&&cp<1){var pi=Math.max(0,Math.min(5,Math.round(cp*(track.children.length-1))-1));if(pi!==lastPi){lastPi=pi;root.style.setProperty("--a",C[pi].c)}}else lastPi=-1;
  var bw=Math.round(scrollY/geo.max*1000)/1000; if(bw!==lastBar){lastBar=bw;bar.style.transform="scaleX("+bw+")"}
  // keep running only while something is still moving; scrolling wakes it up again
  if(cur!==tgt||(ready&&v.seeking)){requestAnimationFrame(frame)}else running=false;
}
function wake(){if(!running){running=true;requestAnimationFrame(frame)}}
function remeasure(){measure();lastTrack="";wake()}
addEventListener("scroll",wake,{passive:true});
addEventListener("resize",remeasure);
addEventListener("load",remeasure);
v.addEventListener("seeked",wake);
function go(){if(ready)return;dur=v.duration||26;ready=true;v.currentTime=0;$("loader").className="off";remeasure()}
if(v.readyState>=1)go();else v.addEventListener("loadedmetadata",go);
v.addEventListener("error",function(){$("lt").textContent="Video could not load. Refresh to retry."});
measure();wake();
if(document.fonts&&document.fonts.ready)document.fonts.ready.then(remeasure);
var d=$("dlg");["reg1","reg2"].forEach(function(i){$(i).addEventListener("click",function(){location.href="/register.html#events"})});

(function(){
var T=new Date("2027-01-20T00:00:00+05:30").getTime(),ids=["d","h","m","s"],last=[],els=ids.map(function(i){return $(i)});
function pad(n){return n<10?"0"+n:""+n}
function tick(){
 var diff=Math.max(0,T-Date.now()),sec=Math.floor(diff/1000);
 var vals=[Math.floor(sec/86400),Math.floor(sec%86400/3600),Math.floor(sec%3600/60),sec%60];
 vals.forEach(function(x,i){var s=pad(x);if(last[i]!==s){els[i].textContent=s;els[i].classList.remove("tick");void els[i].offsetWidth;els[i].classList.add("tick");last[i]=s}});
 if(diff===0)document.querySelector(".cd h2").textContent="The mission is live";
}
tick();setInterval(tick,1000);
var cv=$("cv"),rm=matchMedia("(prefers-reduced-motion:reduce)").matches;
if("IntersectionObserver" in window&&!rm){new IntersectionObserver(function(e){e[0].isIntersecting?cv.play().catch(function(){}):cv.pause()},{threshold:.2}).observe($("countdown"))}
})();
