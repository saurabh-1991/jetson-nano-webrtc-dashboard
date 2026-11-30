import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './App.css'
import { initializeEventLogger } from './services/eventLogger'

initializeEventLogger()

// #region agent log
fetch('http://127.0.0.1:7461/ingest/13dd2c36-3456-446c-b431-659f7eb7560d',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'e4b16f'},body:JSON.stringify({sessionId:'e4b16f',runId:'pre-fix',hypothesisId:'H5',location:'main.jsx:boot',message:'react_module_evaluated',data:{href:String(location.href||'')},timestamp:Date.now()})}).catch(()=>{});
const _debugHealthHost = `${location.protocol}//${location.hostname}:8000/health`;
const _debugHealthStarted = Date.now();
fetch(_debugHealthHost).then(async (res) => {
  let body = null;
  try { body = await res.json(); } catch (_e) { body = null; }
  fetch('http://127.0.0.1:7461/ingest/13dd2c36-3456-446c-b431-659f7eb7560d',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'e4b16f'},body:JSON.stringify({sessionId:'e4b16f',runId:'pre-fix',hypothesisId:'H4',location:'main.jsx:health',message:'direct_backend_health',data:{ok:res.ok,status:res.status,durationMs:Date.now()-_debugHealthStarted,processUptimeSeconds:body&&body.process_uptime_seconds,backendStatus:body&&body.status},timestamp:Date.now()})}).catch(()=>{});
}).catch((err) => {
  fetch('http://127.0.0.1:7461/ingest/13dd2c36-3456-446c-b431-659f7eb7560d',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'e4b16f'},body:JSON.stringify({sessionId:'e4b16f',runId:'pre-fix',hypothesisId:'H4',location:'main.jsx:health',message:'direct_backend_health_failed',data:{durationMs:Date.now()-_debugHealthStarted,error:String(err&&err.message||err)},timestamp:Date.now()})}).catch(()=>{});
});
// #endregion

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
