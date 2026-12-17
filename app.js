const $ = (id) => document.getElementById(id);
let mode = "local";
let notes = JSON.parse(localStorage.getItem("morgoth_notes") || "[]");

function renderNotes(){
  $("notes").innerHTML = "";
  if(!notes.length){ $("notes").innerHTML = '<div class="hint">Your private vault is empty. Add a note above.</div>'; return; }
  notes.forEach((note,index)=>{
    const el=document.createElement("div"); el.className="note";
    const del=document.createElement("button"); del.textContent="DELETE"; del.onclick=()=>{notes.splice(index,1);persistNotes();};
    const body=document.createElement("span"); body.textContent=note;
    el.append(del,body); $("notes").append(el);
  });
}
function persistNotes(){localStorage.setItem("morgoth_notes",JSON.stringify(notes));renderNotes();}
$("saveNote").onclick=()=>{const v=$("noteInput").value.trim();if(!v)return;notes.unshift(v);$("noteInput").value="";persistNotes();};
renderNotes();

function setMode(next){
  mode=next;
  document.querySelectorAll(".mode").forEach(b=>b.classList.toggle("active",b.dataset.mode===mode));
  $("localPanel").classList.toggle("hidden",mode!=="local");
  $("chatPanel").classList.toggle("hidden",mode==="local");
  $("modeTitle").textContent=mode==="research"?"Research intelligence":"Cloud intelligence";
  $("modeDesc").textContent=mode==="research"?"Live web research with source citations.":"Advanced reasoning, coding and problem solving.";
  $("hint").textContent=mode==="research"?"Your prompt is sent to the cloud AI with web search enabled. Private Vault notes are never attached.":"Your prompt is sent to the configured cloud AI. Private Vault notes are never attached automatically.";
}
document.querySelectorAll(".mode").forEach(b=>b.onclick=()=>setMode(b.dataset.mode));

function addMessage(text,kind){
  const el=document.createElement("div");el.className="bubble "+kind;el.textContent=text;$("messages").append(el);$("messages").scrollTop=$("messages").scrollHeight;return el;
}
async function send(){
  const input=$("prompt"), message=input.value.trim();if(!message)return;
  input.value="";addMessage(message,"user");
  const waiting=addMessage("Morgoth is thinking…","assistant");$("send").disabled=true;
  try{
    const response=await fetch("/api/chat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({message,mode})});
    const data=await response.json();if(!response.ok)throw new Error(data.error||"Request failed");
    waiting.textContent=data.answer;
  }catch(err){waiting.textContent="I couldn't connect: "+err.message;}
  finally{$("send").disabled=false;}
}
$("send").onclick=send;
$("prompt").addEventListener("keydown",e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();send();}});
document.querySelectorAll(".quickgrid button").forEach(b=>b.onclick=()=>{setMode(b.dataset.prompt.startsWith("Research")?"research":"cloud");$("prompt").value=b.dataset.prompt;$("prompt").focus();});
if("serviceWorker" in navigator)window.addEventListener("load",()=>navigator.serviceWorker.register("/service-worker.js").catch(()=>{}));
