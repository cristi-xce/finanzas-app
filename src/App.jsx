import { useState, useEffect, useCallback } from "react";

// ══════════════════════════════════════════════════════════════════════════
// CONFIG DEFAULT
// ══════════════════════════════════════════════════════════════════════════
const DEFAULT_CFG = {
  sheetId:      "TU_SHEET_ID",
  apiKey:       "TU_GOOGLE_API_KEY",        // lectura pública (GET)
  accessToken:  "",                          // OAuth token para escritura (POST)
  ollamaUrl:    "https://TU-TUNNEL.trycloudflare.com",
  ollamaModel:  "qwen2.5:7b",
  ingresoMes:   1800000,
  metaAhorro:   300000,
  limiteFijos:  200000,
  limiteVars:   700000,
  limiteTC:     500000,
  diaVencTC:    15,
};

const CATS = {
  "Supermercado":    { icon:"🛒", color:"#4ade80" },
  "Restaurante":     { icon:"🍽️",  color:"#fb923c" },
  "Transporte":      { icon:"🚌", color:"#60a5fa" },
  "Salud":           { icon:"💊", color:"#f472b6" },
  "Entretenimiento": { icon:"🎬", color:"#a78bfa" },
  "Ropa":            { icon:"👗", color:"#34d399" },
  "Servicios":       { icon:"💡", color:"#fbbf24" },
  "Suscripción":     { icon:"🔁", color:"#e879f9" },
  "Pago TC":         { icon:"💳", color:"#4ade80" },
  "Ingreso":         { icon:"💰", color:"#4ade80" },
  "Otros":           { icon:"📦", color:"#94a3b8" },
};

const MESES    = ["Enero","Febrero","Marzo","Abril","Mayo","Junio","Julio","Agosto","Septiembre","Octubre","Noviembre","Diciembre"];
const hoy      = new Date();
const MES      = hoy.getMonth();
const AÑO      = hoy.getFullYear();
const DIAS_MES = new Date(AÑO, MES+1, 0).getDate();
const DIAS_R   = DIAS_MES - hoy.getDate();
const fCLP     = n => "$" + Math.round(Math.abs(n)).toLocaleString("es-CL");
const fFecha   = s => s?.split("-").reverse().join("/") || "";
const hoyISO   = () => hoy.toISOString().split("T")[0];

// ══════════════════════════════════════════════════════════════════════════
// LOCAL STORAGE
// ══════════════════════════════════════════════════════════════════════════
function useLS(key, init) {
  const [v, set] = useState(() => {
    try { const s = localStorage.getItem(key); return s ? JSON.parse(s) : init; }
    catch { return init; }
  });
  useEffect(() => { try { localStorage.setItem(key, JSON.stringify(v)); } catch{} }, [key,v]);
  return [v, set];
}

// ══════════════════════════════════════════════════════════════════════════
// GOOGLE SHEETS API
// ══════════════════════════════════════════════════════════════════════════
async function sheetGet(cfg, range) {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${cfg.sheetId}/values/${encodeURIComponent(range)}?key=${cfg.apiKey}`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Sheets GET ${r.status}`);
  return (await r.json()).values || [];
}

// Append al final de la hoja (para agregar ingresos desde la app)
async function sheetAppend(cfg, range, values) {
  if (!cfg.accessToken) throw new Error("Se necesita OAuth token para escribir. Configúralo en ⚙");
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${cfg.sheetId}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;
  const r = await fetch(url, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${cfg.accessToken}`,
      "Content-Type":  "application/json",
    },
    body: JSON.stringify({ values }),
  });
  if (!r.ok) {
    const err = await r.json().catch(()=>({}));
    throw new Error(err.error?.message || `Sheets POST ${r.status}`);
  }
  return r.json();
}

function parsearMovimientos(rows) {
  return rows.map(r => ({
    id:        r[0]  || "",
    fecha:     r[1]  || "",
    tipo:      r[2]  || "",
    raw:       r[3]  || "",
    parseado:  r[4]  || "",
    corregido: r[5]  || "",
    montoOrig: parseFloat((r[6]||"0").replace(/[^\d.-]/g,"")) || 0,
    moneda:    r[7]  || "CLP",
    montoCLP:  parseFloat((r[8]||"0").replace(/[^\d.-]/g,"")) || 0,
    categoria: r[9]  || "Otros",
    tipoGasto: r[10] || "variable",
    medio:     r[11] || "débito",
    tcEstado:  r[12] || "",
    fechaTC:   r[13] || "",
    confianza: r[14] || "media",
    revisado:  r[15] === "✓",
    comercio:  r[5] || r[4] || r[3] || "—",
  })).filter(r => r.id);
}

// ══════════════════════════════════════════════════════════════════════════
// CÁLCULOS
// ══════════════════════════════════════════════════════════════════════════
function calcular(movs, cfg) {
  const gastos   = movs.filter(m => m.tipo !== "pago_tc_real" && m.tipoGasto !== "ingreso");
  const pagosTC  = movs.filter(m => m.tipo === "pago_tc_real");
  const ingresos = movs.filter(m => m.tipoGasto === "ingreso");

  const totalIngresos = cfg.ingresoMes + ingresos.reduce((s,m)=>s+m.montoCLP,0);
  const fijos   = gastos.filter(m=>m.tipoGasto==="fijo").reduce((s,m)=>s+m.montoCLP,0);
  const vars    = gastos.filter(m=>m.tipoGasto==="variable").reduce((s,m)=>s+m.montoCLP,0);
  const tcComp  = gastos.filter(m=>m.medio==="TC").reduce((s,m)=>s+m.montoCLP,0);
  const tcPag   = pagosTC.reduce((s,m)=>s+m.montoCLP,0);
  const tcDeuda = tcComp - tcPag;

  const dispNeto = totalIngresos - fijos - vars - cfg.metaAhorro;

  const dia = hoy.getDate();
  const varDia  = dia > 1 ? vars/(dia-1) : 0;
  const varProy = vars + varDia * DIAS_R;

  const porCat = {};
  gastos.forEach(m => { porCat[m.categoria] = (porCat[m.categoria]||0)+m.montoCLP; });

  return { totalIngresos, fijos, vars, tcComp, tcPag, tcDeuda,
           dispNeto, varDia, varProy, porCat,
           totalGastos: fijos+vars };
}

// ══════════════════════════════════════════════════════════════════════════
// DEMO DATA
// ══════════════════════════════════════════════════════════════════════════
const p = d => `${AÑO}-${String(MES+1).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
const DEMO = [
  {id:"M001",fecha:p(1), tipo:"pago_tc",      comercio:"Netflix",           montoCLP:8990,  categoria:"Suscripción", tipoGasto:"fijo",     medio:"TC",    tcEstado:"pendiente",confianza:"alta", revisado:true},
  {id:"M002",fecha:p(1), tipo:"pago_tc",      comercio:"Spotify",           montoCLP:5990,  categoria:"Suscripción", tipoGasto:"fijo",     medio:"TC",    tcEstado:"pendiente",confianza:"alta", revisado:true},
  {id:"M003",fecha:p(2), tipo:"servipag",     comercio:"Aguas Andinas",     montoCLP:61005, categoria:"Servicios",   tipoGasto:"fijo",     medio:"débito",tcEstado:"",         confianza:"alta", revisado:true},
  {id:"M004",fecha:p(3), tipo:"pago_tc",      comercio:"Lider Express",     montoCLP:34900, categoria:"Supermercado",tipoGasto:"variable", medio:"TC",    tcEstado:"pendiente",confianza:"alta", revisado:true},
  {id:"M005",fecha:p(4), tipo:"transferencia_out",comercio:"Fran Cattaneo · Padeeel",montoCLP:9500,categoria:"Otros",tipoGasto:"variable",medio:"débito",tcEstado:"",         confianza:"alta", revisado:true},
  {id:"M006",fecha:p(5), tipo:"pago_tc",      comercio:"Rappi",             montoCLP:18500, categoria:"Restaurante", tipoGasto:"variable", medio:"TC",    tcEstado:"pendiente",confianza:"alta", revisado:true},
  {id:"M007",fecha:p(7), tipo:"pago_tc",      comercio:"Farmacia Cruz Verde",montoCLP:22300,categoria:"Salud",       tipoGasto:"variable", medio:"TC",    tcEstado:"pendiente",confianza:"baja", revisado:false},
  {id:"M008",fecha:p(9), tipo:"pago_tc_real", comercio:"Pago TC WORLDMEMBER VISA ****2829",montoCLP:253716,categoria:"Pago TC",tipoGasto:"pago_tc",medio:"débito",tcEstado:"pagado",confianza:"alta",revisado:true},
  // Ingreso externo recibido (transferencia_in)
  {id:"M009",fecha:p(6), tipo:"transferencia_in",comercio:"Transferencia de Pedro López",montoCLP:50000,categoria:"Ingreso",tipoGasto:"ingreso",medio:"débito",tcEstado:"",confianza:"media",revisado:true},
];

// ══════════════════════════════════════════════════════════════════════════
// ESTILOS
// ══════════════════════════════════════════════════════════════════════════
const C = {
  card: (x={}) => ({background:"#12121e",borderRadius:20,padding:16,marginBottom:12,...x}),
  inp:  {width:"100%",background:"#0a0a14",border:"1px solid #252538",borderRadius:10,
         padding:"10px 12px",color:"#e2e2f2",fontSize:14,fontFamily:"inherit",boxSizing:"border-box"},
  btn:  (bg,fg,x={}) => ({border:"none",cursor:"pointer",fontFamily:"inherit",fontWeight:800,
         borderRadius:12,background:bg,color:fg,...x}),
  row:  (x={}) => ({display:"flex",alignItems:"center",justifyContent:"space-between",
         padding:"9px 0",borderBottom:"1px solid #1a1a2e",...x}),
};

// ══════════════════════════════════════════════════════════════════════════
// COMPONENTES BASE
// ══════════════════════════════════════════════════════════════════════════
function TabBar({ tab, setTab }) {
  const tabs = [["plan","◎","Plan"],["ingresos","↑","Ingresos"],["tc","💳","TC"],["gastos","↓","Gastos"],["config","⚙","Config"]];
  return (
    <div style={{position:"fixed",bottom:0,left:"50%",transform:"translateX(-50%)",
                 width:"100%",maxWidth:430,background:"#0a0a12",
                 borderTop:"1px solid #1a1a2e",display:"flex",zIndex:100,
                 paddingBottom:"env(safe-area-inset-bottom,8px)"}}>
      {tabs.map(([id,ic,lb]) => (
        <button key={id} onClick={()=>setTab(id)} style={{
          flex:1,padding:"11px 0 7px",border:"none",background:"none",cursor:"pointer",
          display:"flex",flexDirection:"column",alignItems:"center",gap:2,
          color:tab===id?"#c8f135":"#3a3a5a",fontFamily:"inherit",transition:"color .2s"
        }}>
          <span style={{fontSize:16}}>{ic}</span>
          <span style={{fontSize:9,fontWeight:700,letterSpacing:".06em",textTransform:"uppercase"}}>{lb}</span>
        </button>
      ))}
    </div>
  );
}

function Barra({ v, max, color }) {
  const pct = Math.min(100,(v/max)*100);
  return (
    <div style={{background:"#1a1a2e",borderRadius:99,height:5}}>
      <div style={{background:v<=max?color:"#f87171",borderRadius:99,height:"100%",width:`${pct}%`,transition:"width .8s"}}/>
    </div>
  );
}

function BadgeConf({ n }) {
  const m = {alta:["#4ade80","✓"],media:["#fbbf24","~"],baja:["#f87171","⚠"]};
  const [c,i] = m[n]||["#94a3b8","?"];
  return <span style={{fontSize:9,color:c,fontWeight:800,background:c+"18",padding:"2px 6px",borderRadius:99}}>{i} {n}</span>;
}

// ══════════════════════════════════════════════════════════════════════════
// VISTA: PLAN
// ══════════════════════════════════════════════════════════════════════════
function ViewPlan({ movs, cfg, loading, onRefresh }) {
  const c = calcular(movs, cfg);
  const pct = Math.max(0,Math.min(100,(c.dispNeto/c.totalIngresos)*100));
  const col = pct>40?"#c8f135":pct>20?"#fbbf24":"#f87171";

  return (
    <div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end",padding:"20px 0 14px"}}>
        <div>
          <p style={{margin:0,fontSize:11,color:"#55558a",textTransform:"uppercase",letterSpacing:".12em"}}>{MESES[MES]} {AÑO}</p>
          <h1 style={{margin:"2px 0 0",fontSize:22,fontWeight:800,color:"#e2e2f2",letterSpacing:"-.02em"}}>Mi Plan</h1>
        </div>
        <button onClick={onRefresh} disabled={loading}
          style={C.btn("#c8f13514","#c8f135",{padding:"7px 13px",fontSize:11,border:"1px solid #c8f13528"})}>
          {loading?"⟳ …":"⟳ Sync"}
        </button>
      </div>

      {/* DISPONIBLE */}
      <div style={{background:"linear-gradient(135deg,#12121e,#1c1c2e)",border:`1px solid ${col}22`,
                   borderRadius:24,padding:"22px 20px 18px",marginBottom:12,position:"relative",overflow:"hidden"}}>
        <div style={{position:"absolute",top:-50,right:-50,width:180,height:180,borderRadius:"50%",background:`${col}08`}}/>
        <p style={{margin:"0 0 2px",fontSize:10,color:"#55558a",textTransform:"uppercase",letterSpacing:".12em",fontWeight:600}}>DISPONIBLE NETO</p>
        <p style={{margin:"0 0 14px",fontSize:44,fontWeight:800,color:col,letterSpacing:"-.03em",lineHeight:1}}>
          {c.dispNeto>=0?fCLP(c.dispNeto):"−"+fCLP(c.dispNeto)}
        </p>
        <div style={{background:"#1a1a2e",borderRadius:99,height:6,marginBottom:8}}>
          <div style={{background:col,borderRadius:99,height:"100%",width:`${pct}%`,transition:"width 1s"}}/>
        </div>
        <div style={{display:"flex",justifyContent:"space-between",fontSize:11,color:"#55558a"}}>
          <span>Gastado {fCLP(c.totalGastos)}</span>
          <span>{DIAS_R} días</span>
        </div>
      </div>

      {/* TC alert */}
      {c.tcDeuda > 0 && (
        <div style={C.card({background:"#1a0e0e",border:"1px solid #f8717128",marginBottom:12})}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
            <div>
              <p style={{margin:"0 0 2px",fontSize:10,color:"#f87171",fontWeight:700,textTransform:"uppercase",letterSpacing:".08em"}}>💳 TC pendiente</p>
              <p style={{margin:0,fontSize:24,fontWeight:800,color:"#f87171"}}>{fCLP(c.tcDeuda)}</p>
            </div>
            <div style={{textAlign:"right"}}>
              <p style={{margin:"0 0 2px",fontSize:10,color:"#55558a"}}>Si pagas todo</p>
              <p style={{margin:0,fontSize:13,fontWeight:700,color:"#4ade80"}}>{fCLP(c.dispNeto - c.tcDeuda)} libres</p>
            </div>
          </div>
        </div>
      )}

      {/* Fijos / Variables */}
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:12}}>
        {[
          {lb:"Fijos",    v:c.fijos, max:cfg.limiteFijos, col:"#a78bfa", ic:"🔒"},
          {lb:"Variables",v:c.vars,  max:cfg.limiteVars,  col:"#fb923c", ic:"〜"},
        ].map(it=>(
          <div key={it.lb} style={{background:"#12121e",borderRadius:18,border:`1px solid ${it.col}20`,padding:"13px 14px 11px"}}>
            <p style={{margin:"0 0 2px",fontSize:18}}>{it.ic}</p>
            <p style={{margin:"0 0 2px",fontSize:10,color:"#55558a",fontWeight:700,textTransform:"uppercase",letterSpacing:".06em"}}>{it.lb}</p>
            <p style={{margin:"0 0 7px",fontSize:18,fontWeight:800,color:it.v<=it.max?it.col:"#f87171"}}>{fCLP(it.v)}</p>
            <Barra v={it.v} max={it.max} color={it.col}/>
            <p style={{margin:"4px 0 0",fontSize:10,color:"#44446a"}}>lím. {fCLP(it.max)}</p>
          </div>
        ))}
      </div>

      {/* Resumen */}
      <div style={C.card()}>
        <p style={{margin:"0 0 10px",fontSize:10,color:"#55558a",textTransform:"uppercase",letterSpacing:".1em",fontWeight:600}}>Flujo {MESES[MES]}</p>
        {[
          {lb:"Sueldo base",        v:cfg.ingresoMes, col:"#4ade80"},
          {lb:"Otros ingresos",     v:movs.filter(m=>m.tipoGasto==="ingreso").reduce((s,m)=>s+m.montoCLP,0), col:"#4ade80"},
          {lb:"Gastos fijos",       v:-c.fijos,   col:"#a78bfa"},
          {lb:"Gastos variables",   v:-c.vars,    col:"#fb923c"},
          {lb:"TC comprometida",    v:-c.tcDeuda, col:"#f87171"},
          {lb:"Meta ahorro",        v:-cfg.metaAhorro, col:"#fbbf24"},
          {lb:"DISPONIBLE",         v:c.dispNeto, col:c.dispNeto>=0?"#c8f135":"#f87171", bold:true},
        ].map(r=>(
          <div key={r.lb} style={C.row()}>
            <span style={{fontSize:12,color:r.bold?"#c8c8e8":"#9090b0",fontWeight:r.bold?700:400}}>{r.lb}</span>
            <span style={{fontSize:12,fontWeight:r.bold?800:700,color:r.col}}>{r.v>=0?"+":"-"}{fCLP(r.v)}</span>
          </div>
        ))}
      </div>

      {/* Proyección */}
      {c.varDia>0 && (
        <div style={C.card({border:`1px solid ${c.varProy>cfg.limiteVars?"#f8717128":"#c8f13520"}`})}>
          <p style={{margin:"0 0 2px",fontSize:10,color:"#55558a",textTransform:"uppercase",letterSpacing:".1em",fontWeight:600}}>Proyección variables al {DIAS_MES}/{MES+1}</p>
          <p style={{margin:"0 0 2px",fontSize:20,fontWeight:800,color:c.varProy>cfg.limiteVars?"#f87171":"#c8f135"}}>{fCLP(c.varProy)}</p>
          <p style={{margin:0,fontSize:11,color:"#55558a"}}>{fCLP(c.varDia)}/día · límite {fCLP(cfg.limiteVars)}</p>
        </div>
      )}
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════
// VISTA: INGRESOS ← nueva, escribe al Sheet
// ══════════════════════════════════════════════════════════════════════════
function ViewIngresos({ movs, cfg, onIngresosChange }) {
  const [form, setForm] = useState({
    descripcion:"", monto:"", fecha:hoyISO(), categoria:"Ingreso",
    recurrente:false
  });
  const [guardando, setGuardando] = useState(false);
  const [msg, setMsg] = useState(null);

  const ingresos = movs.filter(m=>m.tipoGasto==="ingreso");
  const totalOtros = ingresos.reduce((s,m)=>s+m.montoCLP,0);
  const totalMes = cfg.ingresoMes + totalOtros;

  async function guardar() {
    if (!form.descripcion || !form.monto) return;
    setGuardando(true); setMsg(null);

    const monto = parseInt(String(form.monto).replace(/\D/g,""));
    const id    = "I" + Date.now().toString().slice(-8);

    // Fila con mismo formato que Movimientos
    const fila = [
      id,                    // A id
      form.fecha,            // B fecha
      "transferencia_in",    // C tipo
      form.descripcion,      // D raw
      form.descripcion,      // E parseado
      "",                    // F corregido
      monto,                 // G monto origen
      "CLP",                 // H moneda
      monto,                 // I monto CLP
      "Ingreso",             // J categoría
      "ingreso",             // K tipo gasto
      "débito",              // L medio
      "",                    // M tc estado
      "",                    // N fecha tc
      "alta",                // O confianza
      "✓",                   // P revisado
    ];

    try {
      if (cfg.sheetId !== "TU_SHEET_ID" && cfg.accessToken) {
        await sheetAppend(cfg, "Movimientos!A:P", [fila]);
        setMsg({ok:true, txt:"✓ Guardado en Google Sheet"});
      } else {
        // Modo demo: solo local
        setMsg({ok:true, txt:"✓ Guardado localmente (sin Sheet configurado)"});
      }

      // Agregar al estado local también
      onIngresosChange({
        id, fecha:form.fecha, tipo:"transferencia_in",
        comercio:form.descripcion, montoCLP:monto,
        categoria:"Ingreso", tipoGasto:"ingreso",
        medio:"débito", tcEstado:"", confianza:"alta", revisado:true,
        raw:form.descripcion, parseado:form.descripcion, corregido:"",
        montoOrig:monto, moneda:"CLP", fechaTC:"",
      });

      setForm({descripcion:"",monto:"",fecha:hoyISO(),categoria:"Ingreso",recurrente:false});
    } catch(e) {
      setMsg({ok:false, txt:`✗ ${e.message}`});
    }
    setGuardando(false);
  }

  return (
    <div>
      <div style={{padding:"20px 0 14px"}}>
        <p style={{margin:0,fontSize:11,color:"#55558a",textTransform:"uppercase",letterSpacing:".1em"}}>INGRESOS</p>
        <h2 style={{margin:"2px 0 0",fontSize:20,fontWeight:800,color:"#e2e2f2"}}>{MESES[MES]}</h2>
      </div>

      {/* Resumen ingresos */}
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:12}}>
        {[
          {lb:"Sueldo base",   v:cfg.ingresoMes, col:"#4ade80", ic:"💼"},
          {lb:"Otros ingresos",v:totalOtros,     col:"#60a5fa", ic:"💰"},
        ].map(it=>(
          <div key={it.lb} style={C.card({background:"linear-gradient(135deg,#0e1f14,#121f1a)",
                                           border:`1px solid ${it.col}20`,marginBottom:0})}>
            <p style={{margin:"0 0 4px",fontSize:20}}>{it.ic}</p>
            <p style={{margin:"0 0 2px",fontSize:10,color:"#55558a",textTransform:"uppercase",letterSpacing:".06em",fontWeight:700}}>{it.lb}</p>
            <p style={{margin:0,fontSize:18,fontWeight:800,color:it.col}}>{fCLP(it.v)}</p>
          </div>
        ))}
      </div>

      <div style={C.card({background:"linear-gradient(135deg,#0e1f14,#131f1a)",border:"1px solid #4ade8020",marginBottom:12})}>
        <p style={{margin:"0 0 2px",fontSize:10,color:"#55558a",textTransform:"uppercase",letterSpacing:".1em"}}>Total ingresos {MESES[MES]}</p>
        <p style={{margin:0,fontSize:32,fontWeight:800,color:"#4ade80",letterSpacing:"-.02em"}}>{fCLP(totalMes)}</p>
      </div>

      {/* Formulario nuevo ingreso */}
      <div style={C.card()}>
        <p style={{margin:"0 0 12px",fontSize:12,color:"#4ade80",fontWeight:700}}>+ Registrar ingreso</p>
        <p style={{margin:"0 0 12px",fontSize:11,color:"#55558a"}}>
          Sueldo, transferencia recibida, freelance, etc.
          {cfg.accessToken ? <span style={{color:"#4ade80"}}> · Se guarda en el Sheet ✓</span>
                           : <span style={{color:"#fbbf24"}}> · Configura OAuth en ⚙ para sincronizar</span>}
        </p>

        {[
          {lb:"Descripción",key:"descripcion",tp:"text",ph:"Ej: Sueldo Mayo, Freelance, Arriendo..."},
          {lb:"Monto (CLP)", key:"monto",      tp:"number", ph:"Ej: 1800000"},
          {lb:"Fecha",       key:"fecha",      tp:"date",   ph:""},
        ].map(f=>(
          <div key={f.key} style={{marginBottom:10}}>
            <p style={{margin:"0 0 4px",fontSize:11,color:"#55558a"}}>{f.lb}</p>
            <input type={f.tp} value={form[f.key]} placeholder={f.ph}
              onChange={e=>setForm(p=>({...p,[f.key]:e.target.value}))} style={C.inp}/>
          </div>
        ))}

        <button onClick={guardar} disabled={guardando || !form.descripcion || !form.monto}
          style={C.btn(guardando||!form.descripcion||!form.monto?"#1a1a2e":"#4ade80",
                       guardando||!form.descripcion||!form.monto?"#44446a":"#0a0a12",
                       {width:"100%",padding:12,fontSize:14,marginTop:4})}>
          {guardando ? "Guardando…" : "Guardar ingreso"}
        </button>
        {msg && <p style={{margin:"8px 0 0",fontSize:12,color:msg.ok?"#4ade80":"#f87171"}}>{msg.txt}</p>}
      </div>

      {/* Lista ingresos registrados */}
      {ingresos.length > 0 && (
        <div style={C.card()}>
          <p style={{margin:"0 0 12px",fontSize:10,color:"#55558a",textTransform:"uppercase",letterSpacing:".1em",fontWeight:600}}>
            Ingresos registrados ({ingresos.length})
          </p>
          {ingresos.map(i=>(
            <div key={i.id} style={{display:"flex",alignItems:"center",gap:12,padding:"10px 0",borderBottom:"1px solid #1a1a2e"}}>
              <div style={{width:36,height:36,borderRadius:10,background:"#4ade8018",
                           display:"flex",alignItems:"center",justifyContent:"center",fontSize:18}}>
                💰
              </div>
              <div style={{flex:1,minWidth:0}}>
                <p style={{margin:0,fontSize:13,fontWeight:600,color:"#e2e2f2",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                  {i.comercio}
                </p>
                <p style={{margin:0,fontSize:10,color:"#44446a"}}>{fFecha(i.fecha)}</p>
              </div>
              <p style={{margin:0,fontSize:13,fontWeight:700,color:"#4ade80"}}>+{fCLP(i.montoCLP)}</p>
            </div>
          ))}
        </div>
      )}

      {/* Nota sobre sueldo */}
      <div style={C.card({background:"#12121a",border:"1px solid #55558a28"})}>
        <p style={{margin:"0 0 6px",fontSize:11,color:"#fbbf24",fontWeight:700}}>📌 Sueldo base</p>
        <p style={{margin:"0 0 8px",fontSize:12,color:"#55558a"}}>
          El sueldo base de {fCLP(cfg.ingresoMes)} se configura en ⚙ y se aplica automáticamente cada mes.
          Aquí registras ingresos variables o adicionales.
        </p>
        <p style={{margin:0,fontSize:11,color:"#44446a"}}>
          Las transferencias que recibes desde otros bancos también las captura el script del Mac mini si Santander manda aviso.
        </p>
      </div>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════
// VISTA: TC
// ══════════════════════════════════════════════════════════════════════════
function ViewTC({ movs, cfg }) {
  const c = calcular(movs, cfg);
  const pct = Math.min(100,(c.tcDeuda/cfg.limiteTC)*100);
  const col = pct<60?"#a78bfa":pct<80?"#fbbf24":"#f87171";
  const diaVenc = cfg.diaVencTC;
  const fechaVenc = `${AÑO}-${String(MES+1).padStart(2,"0")}-${String(diaVenc).padStart(2,"0")}`;
  const diasHasta = Math.max(0, diaVenc - hoy.getDate());

  const tcMovs = movs.filter(m=>m.medio==="TC"||m.tipo==="pago_tc_real")
                     .sort((a,b)=>b.fecha.localeCompare(a.fecha));

  return (
    <div>
      <div style={{padding:"20px 0 14px"}}>
        <p style={{margin:0,fontSize:11,color:"#55558a",textTransform:"uppercase",letterSpacing:".1em"}}>TARJETA</p>
        <h2 style={{margin:"2px 0 0",fontSize:20,fontWeight:800,color:"#e2e2f2"}}>Control TC</h2>
      </div>

      <div style={{background:"linear-gradient(135deg,#1a0d1a,#1f1226)",border:`1px solid ${col}22`,
                   borderRadius:24,padding:"22px 20px 18px",marginBottom:12}}>
        <p style={{margin:"0 0 2px",fontSize:10,color:"#55558a",textTransform:"uppercase",letterSpacing:".12em",fontWeight:600}}>DEUDA PENDIENTE</p>
        <p style={{margin:"0 0 14px",fontSize:40,fontWeight:800,color:col,letterSpacing:"-.03em",lineHeight:1}}>
          {fCLP(c.tcDeuda)}
        </p>
        <div style={{background:"#1a1a2e",borderRadius:99,height:6,marginBottom:8}}>
          <div style={{background:col,borderRadius:99,height:"100%",width:`${pct}%`,transition:"width 1s"}}/>
        </div>
        <div style={{display:"flex",justifyContent:"space-between",fontSize:11,color:"#55558a"}}>
          <span>{pct.toFixed(0)}% del límite {fCLP(cfg.limiteTC)}</span>
          <span>Vence en {diasHasta} días</span>
        </div>
      </div>

      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:12}}>
        {[
          {lb:"Compras",     v:c.tcComp, col:"#f87171", ic:"↓"},
          {lb:"Pagado",      v:c.tcPag,  col:"#4ade80", ic:"✓"},
        ].map(it=>(
          <div key={it.lb} style={C.card({marginBottom:0})}>
            <p style={{margin:"0 0 2px",fontSize:18,color:it.col}}>{it.ic}</p>
            <p style={{margin:"0 0 2px",fontSize:10,color:"#55558a",textTransform:"uppercase",letterSpacing:".06em",fontWeight:700}}>{it.lb}</p>
            <p style={{margin:0,fontSize:17,fontWeight:800,color:it.col}}>{fCLP(it.v)}</p>
          </div>
        ))}
      </div>

      <div style={C.card()}>
        <p style={{margin:"0 0 10px",fontSize:10,color:"#55558a",textTransform:"uppercase",letterSpacing:".1em",fontWeight:600}}>Próximo estado</p>
        {[
          {lb:"Fecha vencimiento",         v:fFecha(fechaVenc), col:"#fbbf24"},
          {lb:"Pago mínimo (10%)",         v:fCLP(c.tcDeuda*0.1), col:"#fbbf24"},
          {lb:"Pago total",                v:fCLP(c.tcDeuda), col:"#f87171", bold:true},
          {lb:"Disponible si pagas todo",  v:fCLP(c.dispNeto), col:"#4ade80"},
        ].map(r=>(
          <div key={r.lb} style={C.row()}>
            <span style={{fontSize:12,color:"#9090b0"}}>{r.lb}</span>
            <span style={{fontSize:12,fontWeight:r.bold?800:700,color:r.col}}>{r.v}</span>
          </div>
        ))}
      </div>

      <div style={C.card()}>
        <p style={{margin:"0 0 10px",fontSize:10,color:"#55558a",textTransform:"uppercase",letterSpacing:".1em",fontWeight:600}}>
          Movimientos TC ({tcMovs.length})
        </p>
        {tcMovs.map(m=>{
          const cat = CATS[m.categoria]||CATS["Otros"];
          const esPago = m.tipo==="pago_tc_real";
          return (
            <div key={m.id} style={{display:"flex",alignItems:"center",gap:12,padding:"9px 0",borderBottom:"1px solid #1a1a2e"}}>
              <div style={{width:34,height:34,borderRadius:10,flexShrink:0,
                           background:esPago?"#4ade8018":`${cat.color}18`,
                           display:"flex",alignItems:"center",justifyContent:"center",fontSize:15}}>
                {esPago?"✓":cat.icon}
              </div>
              <div style={{flex:1,minWidth:0}}>
                <p style={{margin:0,fontSize:12,fontWeight:600,color:"#e2e2f2",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                  {m.comercio}
                </p>
                <div style={{display:"flex",gap:5,marginTop:1}}>
                  <span style={{fontSize:10,color:"#44446a"}}>{fFecha(m.fecha)}</span>
                  {!esPago&&<span style={{fontSize:10,color:m.tcEstado==="pagado"?"#4ade80":"#fbbf24"}}>
                    {m.tcEstado==="pagado"?"✓ pagado":"⏳ pendiente"}
                  </span>}
                </div>
              </div>
              <p style={{margin:0,fontSize:12,fontWeight:700,color:esPago?"#4ade80":"#f87171",flexShrink:0}}>
                {esPago?"+":"-"}{fCLP(m.montoCLP)}
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════
// VISTA: GASTOS
// ══════════════════════════════════════════════════════════════════════════
function ViewGastos({ movs }) {
  const [filtro, setFiltro] = useState("todos");
  const gastos = movs.filter(m=>m.tipo!=="pago_tc_real"&&m.tipoGasto!=="ingreso");
  const vista  = filtro==="todos"?gastos:gastos.filter(m=>m.tipoGasto===filtro);
  const sorted = [...vista].sort((a,b)=>b.fecha.localeCompare(a.fecha));
  const c = calcular(movs,{ingresoMes:0,metaAhorro:0,limiteFijos:0,limiteVars:0,limiteTC:0});

  const sinRevisar = gastos.filter(m=>!m.revisado||m.confianza==="baja").length;

  const porCat={};
  gastos.forEach(m=>{porCat[m.categoria]=(porCat[m.categoria]||0)+m.montoCLP;});
  const total = gastos.reduce((s,m)=>s+m.montoCLP,0);

  return (
    <div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end",padding:"20px 0 12px"}}>
        <div>
          <p style={{margin:0,fontSize:11,color:"#55558a",textTransform:"uppercase",letterSpacing:".1em"}}>GASTOS</p>
          <h2 style={{margin:"2px 0 0",fontSize:20,fontWeight:800,color:"#e2e2f2"}}>{MESES[MES]}</h2>
        </div>
        {sinRevisar>0&&(
          <div style={{background:"#1a1500",border:"1px solid #fbbf2430",borderRadius:10,padding:"5px 10px"}}>
            <span style={{fontSize:11,color:"#fbbf24",fontWeight:700}}>⚠ {sinRevisar} revisar</span>
          </div>
        )}
      </div>

      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginBottom:12}}>
        {[["🔒 Fijos",c.fijos,"#a78bfa"],["〜 Variables",c.vars,"#fb923c"]].map(([lb,v,col])=>(
          <div key={lb} style={C.card({marginBottom:0})}>
            <p style={{margin:"0 0 2px",fontSize:11,color:"#55558a"}}>{lb}</p>
            <p style={{margin:0,fontSize:16,fontWeight:800,color:col}}>{fCLP(v)}</p>
          </div>
        ))}
      </div>

      <div style={C.card()}>
        <p style={{margin:"0 0 10px",fontSize:10,color:"#55558a",textTransform:"uppercase",letterSpacing:".1em",fontWeight:600}}>Por categoría</p>
        {Object.entries(porCat).sort((a,b)=>b[1]-a[1]).map(([cat,monto])=>{
          const cc=CATS[cat]||CATS["Otros"];
          const pct=total>0?(monto/total)*100:0;
          return (
            <div key={cat} style={{marginBottom:9}}>
              <div style={{display:"flex",justifyContent:"space-between",marginBottom:3}}>
                <span style={{fontSize:12,color:"#c8c8e8"}}>{cc.icon} {cat}</span>
                <span style={{fontSize:12,fontWeight:700,color:cc.color}}>{fCLP(monto)}</span>
              </div>
              <div style={{background:"#1a1a2e",borderRadius:99,height:4}}>
                <div style={{background:cc.color,borderRadius:99,height:"100%",width:`${pct}%`}}/>
              </div>
            </div>
          );
        })}
        <div style={C.row({borderTop:"1px solid #1a1a2e",borderBottom:"none",paddingTop:10,marginTop:4})}>
          <span style={{fontSize:12,color:"#c8c8e8",fontWeight:700}}>Total</span>
          <span style={{fontSize:14,fontWeight:800,color:"#f87171"}}>{fCLP(total)}</span>
        </div>
      </div>

      <div style={{display:"flex",gap:8,marginBottom:12}}>
        {[["todos","Todos"],["fijo","🔒"],["variable","〜"]].map(([f,lb])=>(
          <button key={f} onClick={()=>setFiltro(f)}
            style={C.btn(filtro===f?"#c8f135":"#1a1a2e",filtro===f?"#0a0a12":"#55558a",
                         {padding:"6px 13px",fontSize:11,borderRadius:99})}>
            {lb}
          </button>
        ))}
      </div>

      <div style={C.card()}>
        <p style={{margin:"0 0 10px",fontSize:10,color:"#55558a",textTransform:"uppercase",letterSpacing:".1em",fontWeight:600}}>
          {sorted.length} movimientos · <span style={{color:"#44446a",fontWeight:400,textTransform:"none"}}>editables en el Sheet</span>
        </p>
        {sorted.map(m=>{
          const cat=CATS[m.categoria]||CATS["Otros"];
          const baja=m.confianza==="baja";
          return (
            <div key={m.id} style={{display:"flex",alignItems:"center",gap:11,padding:"9px 0",borderBottom:"1px solid #1a1a2e",
                                    background:baja?"#1a150022":"transparent"}}>
              <div style={{width:34,height:34,borderRadius:10,flexShrink:0,
                           background:`${cat.color}18`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:15}}>
                {cat.icon}
              </div>
              <div style={{flex:1,minWidth:0}}>
                <p style={{margin:0,fontSize:12,fontWeight:600,color:"#e2e2f2",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                  {m.comercio}
                  {m.corregido&&<span style={{marginLeft:5,fontSize:9,color:"#c8f135"}}>✏</span>}
                </p>
                <div style={{display:"flex",gap:5,marginTop:2,flexWrap:"wrap"}}>
                  <span style={{fontSize:9,color:"#44446a"}}>{fFecha(m.fecha)}</span>
                  <span style={{fontSize:9,color:m.tipoGasto==="fijo"?"#a78bfa":"#fb923c"}}>{m.tipoGasto==="fijo"?"🔒":"〜"}</span>
                  <span style={{fontSize:9,color:m.medio==="TC"?"#f87171":"#60a5fa"}}>{m.medio}</span>
                  {baja&&<BadgeConf n="baja"/>}
                </div>
              </div>
              <p style={{margin:0,fontSize:12,fontWeight:700,color:"#f87171",flexShrink:0}}>−{fCLP(m.montoCLP)}</p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════
// VISTA: CONFIG
// ══════════════════════════════════════════════════════════════════════════
function ViewConfig({ cfg, setCfg }) {
  const [form, setForm] = useState(cfg);
  const [tests, setTests] = useState({});

  const upd = (k,v) => setForm(p=>({...p,[k]:v}));

  async function testSheet() {
    setTests(p=>({...p,sheet:"…"}));
    try {
      await sheetGet(form,"Movimientos!A3:A4");
      setTests(p=>({...p,sheet:"✓ Conectado"}));
    } catch(e) { setTests(p=>({...p,sheet:"✗ "+e.message})); }
  }

  async function testOllama() {
    setTests(p=>({...p,ollama:"…"}));
    try {
      const r = await fetch(`${form.ollamaUrl}/api/tags`,{signal:AbortSignal.timeout(5000)});
      if(r.ok){ const d=await r.json(); setTests(p=>({...p,ollama:"✓ "+d.models?.map(m=>m.name).join(", ")}));}
      else setTests(p=>({...p,ollama:"✗ Error "+r.status}));
    } catch(e){ setTests(p=>({...p,ollama:"✗ "+e.message})); }
  }

  const TxtInp = ({lb,k,tp="text",ph=""}) => (
    <div style={{marginBottom:10}}>
      <p style={{margin:"0 0 4px",fontSize:11,color:"#55558a"}}>{lb}</p>
      <input type={tp} value={form[k]} placeholder={ph}
        onChange={e=>upd(k,tp==="number"?Number(e.target.value):e.target.value)} style={C.inp}/>
    </div>
  );

  return (
    <div>
      <div style={{padding:"20px 0 16px"}}>
        <p style={{margin:0,fontSize:11,color:"#55558a",textTransform:"uppercase",letterSpacing:".1em"}}>AJUSTES</p>
        <h2 style={{margin:"2px 0 0",fontSize:20,fontWeight:800,color:"#e2e2f2"}}>Configuración</h2>
      </div>

      {/* Google Sheets */}
      <div style={C.card()}>
        <p style={{margin:"0 0 4px",fontSize:12,color:"#4ade80",fontWeight:700}}>📊 Google Sheets</p>
        <TxtInp lb="Sheet ID" k="sheetId" ph="1BxiM..."/>
        <TxtInp lb="API Key (lectura)" k="apiKey" ph="AIza..."/>
        <TxtInp lb="OAuth Access Token (escritura desde app)" k="accessToken" ph="ya29..."/>
        <p style={{margin:"0 0 10px",fontSize:10,color:"#55558a"}}>
          El Access Token permite que la app guarde ingresos directamente en el Sheet.
          Obtenlo en Google OAuth Playground o con el script del Mac mini.
        </p>
        <button onClick={testSheet} style={C.btn("#1a1a2e","#4ade80",{width:"100%",padding:9,fontSize:12})}>
          Probar lectura Sheet
        </button>
        {tests.sheet&&<p style={{margin:"6px 0 0",fontSize:11,color:tests.sheet.startsWith("✓")?"#4ade80":"#f87171"}}>{tests.sheet}</p>}
      </div>

      {/* Ollama */}
      <div style={C.card()}>
        <p style={{margin:"0 0 4px",fontSize:12,color:"#c8f135",fontWeight:700}}>🤖 Ollama (Mac mini)</p>
        <TxtInp lb="URL tunnel" k="ollamaUrl" ph="https://abc.trycloudflare.com"/>
        <TxtInp lb="Modelo" k="ollamaModel" ph="qwen2.5:7b"/>
        <button onClick={testOllama} style={C.btn("#1a1a2e","#c8f135",{width:"100%",padding:9,fontSize:12})}>
          Probar Ollama
        </button>
        {tests.ollama&&<p style={{margin:"6px 0 0",fontSize:11,color:tests.ollama.startsWith("✓")?"#4ade80":"#f87171"}}>{tests.ollama}</p>}
      </div>

      {/* Presupuesto */}
      <div style={C.card()}>
        <p style={{margin:"0 0 10px",fontSize:12,color:"#fbbf24",fontWeight:700}}>💰 Presupuesto</p>
        <TxtInp lb="Sueldo base mensual (CLP)" k="ingresoMes" tp="number"/>
        <TxtInp lb="Meta ahorro (CLP)" k="metaAhorro" tp="number"/>
        <TxtInp lb="Límite gastos fijos (CLP)" k="limiteFijos" tp="number"/>
        <TxtInp lb="Límite gastos variables (CLP)" k="limiteVars" tp="number"/>
      </div>

      <div style={C.card()}>
        <p style={{margin:"0 0 10px",fontSize:12,color:"#f87171",fontWeight:700}}>💳 Tarjeta de Crédito</p>
        <TxtInp lb="Límite TC (CLP)" k="limiteTC" tp="number"/>
        <TxtInp lb="Día de vencimiento" k="diaVencTC" tp="number"/>
      </div>

      <button onClick={()=>setCfg({...form})}
        style={C.btn("#c8f135","#0a0a12",{width:"100%",padding:13,fontSize:14,marginBottom:8})}>
        Guardar configuración
      </button>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════
// APP
// ══════════════════════════════════════════════════════════════════════════
export default function App() {
  const [tab, setTab]   = useState("plan");
  const [cfg, setCfg]   = useLS("fin_cfg_v3", DEFAULT_CFG);
  const [movs, setMovs] = useLS("fin_movs_v3", DEMO);
  const [loading, setLoading] = useState(false);
  const [syncTime, setSyncTime] = useState(null);

  const isDemo = cfg.sheetId === "TU_SHEET_ID";

  const syncSheet = useCallback(async () => {
    if (isDemo) return;
    setLoading(true);
    try {
      const rows = await sheetGet(cfg, "Movimientos!A4:P5000");
      if (rows.length) {
        const parsed = rows.slice(1).map(r=>({
          id:r[0]||"",fecha:r[1]||"",tipo:r[2]||"",raw:r[3]||"",
          parseado:r[4]||"",corregido:r[5]||"",
          montoOrig:parseFloat((r[6]||"0").replace(/[^\d.-]/g,""))||0,
          moneda:r[7]||"CLP",
          montoCLP:parseFloat((r[8]||"0").replace(/[^\d.-]/g,""))||0,
          categoria:r[9]||"Otros",tipoGasto:r[10]||"variable",
          medio:r[11]||"débito",tcEstado:r[12]||"",fechaTC:r[13]||"",
          confianza:r[14]||"media",revisado:r[15]==="✓",
          comercio:r[5]||r[4]||r[3]||"—",
        })).filter(r=>r.id);
        const mesFiltro = parsed.filter(m=>{
          if(!m.fecha) return false;
          const d=new Date(m.fecha+"T12:00:00");
          return d.getMonth()===MES&&d.getFullYear()===AÑO;
        });
        if(mesFiltro.length>0) setMovs(mesFiltro);
      }
      setSyncTime(new Date().toLocaleTimeString("es-CL"));
    } catch(e) { console.error("Sync error:", e.message); }
    setLoading(false);
  }, [cfg, isDemo]);

  useEffect(()=>{ syncSheet(); },[]);

  // Agregar ingreso local + refrescar
  function onIngresosChange(nuevoMov) {
    setMovs(prev => [...prev, nuevoMov]);
  }

  const View = {plan:ViewPlan,ingresos:ViewIngresos,tc:ViewTC,gastos:ViewGastos,config:ViewConfig}[tab];

  return (
    <div style={{minHeight:"100vh",background:"#0a0a12",fontFamily:"'DM Sans','Segoe UI',sans-serif",color:"#e2e2f2"}}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;600;700;800&display=swap');
        *{-webkit-tap-highlight-color:transparent;box-sizing:border-box}
        input[type="number"]::-webkit-inner-spin-button{-webkit-appearance:none}
        ::-webkit-scrollbar{display:none}
        input,select,textarea{outline:none}
      `}</style>
      <div style={{maxWidth:430,margin:"0 auto",minHeight:"100vh",paddingBottom:88}}>
        {/* Barra de estado */}
        <div style={{padding:"8px 18px 0",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
          {isDemo
            ? <span style={{fontSize:10,color:"#fbbf24"}}>⚠ Demo · configura Sheet en ⚙</span>
            : syncTime
              ? <span style={{fontSize:10,color:"#4ade8090"}}>✓ Sync {syncTime}</span>
              : <span style={{fontSize:10,color:"#55558a"}}>Sin sincronizar</span>
          }
          {loading&&<span style={{fontSize:10,color:"#c8f135"}}>⟳ cargando…</span>}
        </div>
        <div style={{padding:"0 18px"}}>
          <View movs={movs} cfg={cfg} setCfg={setCfg}
                loading={loading} onRefresh={syncSheet}
                onIngresosChange={onIngresosChange}/>
        </div>
        <TabBar tab={tab} setTab={setTab}/>
      </div>
    </div>
  );
}
