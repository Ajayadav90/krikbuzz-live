import { useEffect, useRef, useState } from 'react';
import { getSpeechRecognition, readVoiceTranscript } from '../../lib/voiceQuestion.js';

export default function VoiceQuestionButton({ disabled, onTranscript }) {
  const recognitionRef=useRef(null);
  const [listening,setListening]=useState(false);
  const [notice,setNotice]=useState('');
  const Recognition=getSpeechRecognition();
  useEffect(()=>()=>{
    const instance=recognitionRef.current;
    recognitionRef.current=null;
    try{instance?.abort();}catch{/* browser already ended */}
  },[]);
  useEffect(()=>{
    if(!disabled||!recognitionRef.current) return;
    const instance=recognitionRef.current;
    recognitionRef.current=null;setListening(false);
    try{instance.abort();}catch{/* already ended */}
  },[disabled]);
  function stop() {
    try{recognitionRef.current?.stop();}catch{
      recognitionRef.current=null;setListening(false);
    }
  }
  function start() {
    if(listening) {stop();return;}
    if(disabled||recognitionRef.current||!Recognition) return;
    setNotice('');
    try {
      const instance=new Recognition();
      instance.lang='en-IN';
      instance.continuous=false;
      instance.interimResults=false;
      recognitionRef.current=instance;
      instance.onresult=event=>{
        if(recognitionRef.current!==instance) return;
        const transcript=readVoiceTranscript(event);
        if(transcript){onTranscript?.(transcript);setNotice('Review the question, then tap Ask AI.');}
      };
      instance.onerror=event=>{
        if(recognitionRef.current!==instance) return;
        if(event.error!=='aborted') setNotice(event.error==='not-allowed'?'Microphone permission was denied. Type your question instead.':'Voice input unavailable. You can type your question instead.');
      };
      instance.onend=()=>{
        if(recognitionRef.current!==instance)return;
        recognitionRef.current=null;setListening(false);
      };
      instance.start();setListening(true);
    } catch {
      recognitionRef.current=null;setListening(false);setNotice('Could not start voice input. Type your question instead.');
    }
  }
  if(!Recognition) return null;
  return (
    <div className="space-y-1">
      <button type="button" onClick={start} disabled={disabled&&!listening} aria-pressed={listening}
        className="inline-flex min-h-10 items-center gap-2 rounded-md border border-kb-line bg-kb-soft px-3 text-sm font-semibold text-kb-ink disabled:opacity-50">
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-3 0h6"/>
        </svg>
        {listening?'Stop listening':'Speak question'}
      </button>
      {(listening||notice)&&<p role="status" className="text-xs text-slate-600">{listening?'Listening…':notice}</p>}
    </div>
  );
}
