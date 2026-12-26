import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ArrowUpRight, Search, LogIn, LogOut, Plus, Pencil, Package, X, ImagePlus, CheckCircle2 } from "lucide-react";
import { supabase, isSupabaseConfigured } from "./lib/supabase";

type Product = {
  id: string; sku: string; name: string; description: string; category: string;
  size_label: string | null; composition: string | null; price_cents: number;
  cost_cents?: number; status: "draft" | "available" | "reserved" | "sold";
  is_published: boolean; measurements?: Record<string, string>;
};
type ImageRow = { id: string; storage_path: string; alt_text: string; sort_order: number };
const categories = ["Vestidos", "Alfaiataria", "Tops", "Calças", "Saias", "Acessórios", "Outros"];
const money = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const emptyForm = { sku: "", name: "", category: "Vestidos", description: "", size_label: "", composition: "", price: "", cost: "", status: "draft" as Product["status"], is_published: false, measurements: "" };

function LoginPanel() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault(); if (!supabase) return;
    setBusy(true); setError("");
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) setError("Não foi possível entrar. Confira e-mail e senha.");
    setBusy(false);
  }
  return <div className="admin-login"><div className="login-card"><small>ÁREA RESTRITA</small><h2>Acesso da equipe</h2><p>Entre com uma conta cadastrada e autorizada como administradora da DRESSED.</p><form onSubmit={submit}><label>E-mail<input type="email" autoComplete="username" value={email} onChange={e=>setEmail(e.target.value)} required /></label><label>Senha<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required /></label>{error&&<p className="error">{error}</p>}<button className="dark-button" disabled={busy}>{busy?"Entrando…":"Entrar no painel"}</button></form></div></div>;
}

function AdminPanel({ userEmail, onClose }: { userEmail: string; onClose: () => void }) {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [images, setImages] = useState<Record<string, ImageRow[]>>({});
  const [signedImages, setSignedImages] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<Product | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [files, setFiles] = useState<FileList | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [reservations, setReservations] = useState<any[]>([]);
  const [sales, setSales] = useState<any[]>([]);

  async function load() {
    if (!supabase) return;
    setError("");
    const { data: profile, error: profileError } = await supabase.from("staff_profiles").select("role").eq("user_id", (await supabase.auth.getUser()).data.user?.id).maybeSingle();
    if (profileError || profile?.role !== "admin") { setAllowed(false); return; }
    setAllowed(true);
    await supabase.rpc("admin_expire_reservations");
    const [p, i, r, s] = await Promise.all([
      supabase.from("products").select("*").order("sku"),
      supabase.from("product_images").select("*").order("sort_order"),
      supabase.from("reservations").select("id,product_id,customer_name,customer_phone,expires_at,status,products(sku,name)").eq("status","active").order("expires_at"),
      supabase.from("sales").select("id,product_id,customer_name,sale_price_cents,payment_status,sold_at,products(sku,name)").order("sold_at",{ascending:false}).limit(50)
    ]);
    if (p.error || i.error || r.error || s.error) { setError("Falha ao carregar dados. Verifique a migração e as permissões do banco."); return; }
    setProducts((p.data ?? []) as Product[]);
    const byProduct: Record<string, ImageRow[]> = {};
    (i.data ?? []).forEach((row: ImageRow & {product_id:string}) => { (byProduct[row.product_id] ||= []).push(row); });
    setImages(byProduct); setReservations(r.data ?? []); setSales(s.data ?? []);
    const paths = (i.data ?? []) as (ImageRow & {product_id:string})[];
    const signed: Record<string,string> = {};
    await Promise.all(paths.map(async row => {
      const { data } = await supabase.storage.from("dressed-products").createSignedUrl(row.storage_path, 3600);
      if (data?.signedUrl) signed[row.id] = data.signedUrl;
    }));
    setSignedImages(signed);
  }
  useEffect(() => { void load(); }, []);
  function startNew() { setEditing(null); setForm({...emptyForm, sku: nextSku(products)}); setFiles(null); }
  function startEdit(p: Product) { setEditing(p); setForm({sku:p.sku,name:p.name,category:p.category,description:p.description,size_label:p.size_label??"",composition:p.composition??"",price:(p.price_cents/100).toFixed(2).replace(".",","),cost:((p.cost_cents??0)/100).toFixed(2).replace(".",","),status:p.status,is_published:p.is_published,measurements:JSON.stringify(p.measurements??{},null,2)}); setFiles(null); }
  async function saveProduct(e: FormEvent) {
    e.preventDefault(); if (!supabase) return;
    setBusy(true); setError(""); setMessage("");
    let measurements: Record<string,string> = {};
    try { measurements = form.measurements.trim()?JSON.parse(form.measurements):{}; if (!measurements || Array.isArray(measurements) || typeof measurements !== "object") throw new Error(); } catch { setError("Medidas precisam estar em formato JSON válido."); setBusy(false); return; }
    const toCents = (v:string) => Math.round(Number(v.replace(/[.]/g,"").replace(",", "."))*100);
    const payload = {sku:form.sku.trim().toUpperCase(),name:form.name.trim(),category:form.category,description:form.description.trim(),size_label:form.size_label.trim()||null,composition:form.composition.trim()||null,price_cents:toCents(form.price||"0"),cost_cents:toCents(form.cost||"0"),status:form.status,is_published:form.is_published&&form.status==="available",measurements};
    const result = editing
      ? await supabase.from("products").update(payload).eq("id",editing.id).select("id").single()
      : await supabase.from("products").insert(payload).select("id").single();
    if (result.error || !result.data) { setError(result.error?.message ?? "Não foi possível salvar."); setBusy(false); return; }
    const productId = result.data.id;
    if (files?.length) {
      for (const [index,file] of Array.from(files).entries()) {
        const safeName = file.name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]/g,"-");
        const path = `${productId}/${Date.now()}-${index}-${safeName}`;
        const upload = await supabase.storage.from("dressed-products").upload(path,file,{upsert:false});
        if (upload.error) { setError("Produto salvo, mas uma imagem não foi enviada: "+upload.error.message); setBusy(false); await load(); return; }
        const imageInsert = await supabase.from("product_images").insert({product_id:productId,storage_path:path,alt_text:form.name,sort_order:(images[productId]?.length??0)+index});
        if (imageInsert.error) { setError("Imagem enviada, mas o registro falhou: "+imageInsert.error.message); setBusy(false); await load(); return; }
      }
    }
    setMessage("Produto salvo."); setEditing(null); setForm(emptyForm); setFiles(null); await load(); setBusy(false);
  }
  async function reserveProduct(p:Product) {
    if(!supabase)return;
    const customer_name=window.prompt("Nome do cliente para a reserva:");
    if(!customer_name?.trim())return;
    const customer_phone=window.prompt("Telefone/WhatsApp do cliente:");
    if(!customer_phone?.trim())return;
    const {error}=await supabase.rpc("admin_reserve_product",{p_product_id:p.id,p_customer_name:customer_name,p_customer_phone:customer_phone,p_hours:24});
    if(error)setError(error.message);else{setMessage("Peça reservada por 24 horas.");await load();}
  }
  async function cancelReservation(id:string) {
    if(!supabase)return;
    const {error}=await supabase.rpc("admin_cancel_reservation",{p_reservation_id:id});
    if(error)setError(error.message);else{setMessage("Reserva cancelada e peça liberada.");await load();}
  }
  async function registerSale(p:Product) {
    if(!supabase)return;
    const customer_name=window.prompt("Nome do cliente:");
    if(!customer_name?.trim())return;
    const customer_phone=window.prompt("Telefone/WhatsApp (opcional):")??"";
    const sale_price=window.prompt("Valor final da venda em reais:",(p.price_cents/100).toFixed(2).replace(".",","));
    if(sale_price===null)return;
    const cents=Math.round(Number(sale_price.replace(/\\./g,"").replace(",", "."))*100);
    if(!Number.isFinite(cents)||cents<0){setError("Valor de venda inválido.");return;}
    const {error}=await supabase.rpc("admin_register_sale",{p_product_id:p.id,p_customer_name:customer_name,p_customer_phone:customer_phone,p_sale_price_cents:cents,p_notes:null});
    if(error)setError(error.message);else{setMessage("Venda registrada. O pagamento permanece pendente até confirmação.");await load();}
  }
  function exportSalesCsv() {
    const rows = [["SKU","Produto","Cliente","Valor","Pagamento","Data"], ...sales.map(s=>[s.products?.sku??"",s.products?.name??"",s.customer_name??"",String((s.sale_price_cents/100).toFixed(2)).replace(".",","),s.payment_status,new Date(s.sold_at).toLocaleString("pt-BR")])];
    const csv = "\uFEFF" + rows.map(row=>row.map(value=>'"'+String(value).replace(/"/g,'""')+'"').join(";")).join("\n");
    const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8;"}));
    const anchor=document.createElement("a");anchor.href=url;anchor.download="dressed-vendas.csv";anchor.click();URL.revokeObjectURL(url);
  }
  async function markPaid(id:string) {
    if(!supabase)return;
    const {error}=await supabase.from("sales").update({payment_status:"paid"}).eq("id",id);
    if(error)setError(error.message);else{setMessage("Pagamento confirmado.");await load();}
  }
  async function signOut(){if(supabase)await supabase.auth.signOut({scope:"local"});onClose();}
  const available=products.filter(p=>p.status==="available").length;
  const reserved=products.filter(p=>p.status==="reserved").length;
  const sold=products.filter(p=>p.status==="sold").length;
  const revenue=sales.filter(s=>s.payment_status==="paid").reduce((sum,s)=>sum+s.sale_price_cents,0);
  if(allowed===null)return <div className="admin-screen"><p>Verificando permissões administrativas…</p></div>;
  if(!allowed)return <div className="admin-screen"><div className="login-card"><h2>Acesso não autorizado</h2><p>Esta conta não possui perfil de administradora na DRESSED.</p><button className="dark-button" onClick={signOut}>Sair</button></div></div>;
  return <section className="admin-screen"><div className="admin-head"><div><small>PAINEL ADMINISTRATIVO</small><h1>Gestão DRESSED</h1><p>{userEmail}</p></div><button className="outline-button" onClick={signOut}><LogOut size={15}/> Sair</button></div>
    {error&&<p className="error notice">{error}</p>}{message&&<p className="success notice"><CheckCircle2 size={15}/>{message}</p>}
    <div className="stats"><div><span>Disponíveis</span><b>{available}</b></div><div><span>Reservadas</span><b>{reserved}</b></div><div><span>Vendidas</span><b>{sold}</b></div><div><span>Vendas pagas</span><b>{money(revenue)}</b></div></div>
    <div className="admin-section-title"><div><small>CATÁLOGO E ESTOQUE</small><h2>Peças cadastradas</h2></div><button className="dark-button compact" onClick={startNew}><Plus size={15}/> Nova peça</button></div>
    {editing!==null||form.sku!==""?<form className="product-form" onSubmit={saveProduct}><div className="form-title"><h3>{editing?"Editar peça":"Cadastrar peça"}</h3><button type="button" className="icon-close" onClick={()=>{setEditing(null);setForm(emptyForm)}}><X size={18}/></button></div><div className="form-grid">
      <label>Código SKU<input required pattern="DRS-[0-9]{3}" value={form.sku} onChange={e=>setForm({...form,sku:e.target.value.toUpperCase()})}/></label>
      <label>Nome da peça<input required value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>
      <label>Categoria<select value={form.category} onChange={e=>setForm({...form,category:e.target.value})}>{categories.map(c=><option key={c}>{c}</option>)}</select></label>
      <label>Tamanho<input value={form.size_label} onChange={e=>setForm({...form,size_label:e.target.value})}/></label>
      <label>Preço (R$)<input inputMode="decimal" value={form.price} onChange={e=>setForm({...form,price:e.target.value})} placeholder="0,00"/></label>
      <label>Custo interno (R$) — restrito<input inputMode="decimal" value={form.cost} onChange={e=>setForm({...form,cost:e.target.value})} placeholder="0,00"/></label>
      <label>Composição<input value={form.composition} onChange={e=>setForm({...form,composition:e.target.value})}/></label>
      <label>Status<select value={form.status} onChange={e=>setForm({...form,status:e.target.value as Product["status"],is_published:e.target.value==="available"&&form.is_published})}><option value="draft">Rascunho</option><option value="available">Disponível</option><option value="reserved">Reservada</option><option value="sold">Vendida</option></select></label>
      <label className="wide">Descrição<textarea rows={3} value={form.description} onChange={e=>setForm({...form,description:e.target.value})}/></label>
      <label className="wide">Medidas (JSON) — ex.: {"{ \"busto\": \"90 cm\" }"}<textarea rows={2} value={form.measurements} onChange={e=>setForm({...form,measurements:e.target.value})} placeholder='{"busto":"90 cm","cintura":"72 cm"}'/></label>
      <label className="wide file-label"><ImagePlus size={17}/> Fotografias (pode selecionar várias)<input type="file" accept="image/*" multiple onChange={e=>setFiles(e.target.files)}/></label>
      <label className="checkline wide"><input type="checkbox" checked={form.is_published} disabled={form.status!=="available"} onChange={e=>setForm({...form,is_published:e.target.checked})}/> Publicar na vitrine (somente se disponível)</label>
    </div><div className="form-actions"><button type="submit" className="dark-button" disabled={busy}>{busy?"Salvando…":"Salvar peça"}</button></div></form>:null}
    <div className="admin-list">{products.map(p=><article className="admin-product" key={p.id}><div className="admin-thumb">{images[p.id]?.[0]&&signedImages[images[p.id][0].id]?<img src={signedImages[images[p.id][0].id]} alt=""/>:<Package size={22}/>}</div><div className="admin-product-info"><b>{p.sku} · {p.name}</b><span>{p.category} · {p.size_label||"Tamanho não informado"} · {money(p.price_cents)}</span><small>Status: {p.status}{p.is_published?" · Publicada":""}</small></div><button className="outline-button" onClick={()=>startEdit(p)}><Pencil size={14}/> Editar</button>{p.status==="available"&&<button className="outline-button" onClick={()=>reserveProduct(p)}>Reservar</button>}{(p.status==="available"||p.status==="reserved")&&<button className="outline-button" onClick={()=>registerSale(p)}>Registrar venda</button>}</article>)}</div>
    <div className="admin-section-title"><div><small>ATENDIMENTO</small><h2>Reservas ativas</h2></div></div>
    {reservations.length?reservations.map(r=><div className="record-row" key={r.id}><span><b>{r.products?.sku} · {r.products?.name}</b><small>{r.customer_name} · {r.customer_phone} · até {new Date(r.expires_at).toLocaleString("pt-BR")}</small></span><button className="outline-button" onClick={()=>cancelReservation(r.id)}>Cancelar reserva</button></div>):<p className="muted">Nenhuma reserva ativa.</p>}
    <div className="admin-section-title"><div><small>COMERCIAL</small><h2>Vendas recentes</h2></div><button className="outline-button" onClick={exportSalesCsv}>Exportar CSV</button></div>
    {sales.length?sales.map(s=><div className="record-row" key={s.id}><span><b>{s.products?.sku} · {s.products?.name}</b><small>{s.customer_name} · {money(s.sale_price_cents)} · {s.payment_status==="paid"?"Pago":"Pendente"}</small></span>{s.payment_status==="pending"&&<button className="outline-button" onClick={()=>markPaid(s.id)}>Confirmar pagamento</button>}</div>):<p className="muted">Nenhuma venda registrada.</p>}
  </section>;
}
function nextSku(products:Product[]) { const used=new Set(products.map(p=>p.sku)); for(let n=1;n<=35;n++){const sku="DRS-"+String(n).padStart(3,"0");if(!used.has(sku))return sku;}return "DRS-035"; }

export default function App(){
 const [query,setQuery]=useState("");const [category,setCategory]=useState("Todas");const [catalog,setCatalog]=useState<any[]>([]);const [adminOpen,setAdminOpen]=useState(location.hash==="#admin");const [sessionEmail,setSessionEmail]=useState<string|null>(null);
 useEffect(()=>{if(!supabase)return;void (async()=>{const {data}=await supabase.from("public_catalog").select("*");const rows=data??[];setCatalog(rows);const urls:Record<string,string>={};for(const p of rows){for(const img of (p.images??[])){const {data:signed}=await supabase.storage.from("dressed-products").createSignedUrl(img.storage_path,3600);if(signed?.signedUrl)urls[img.storage_path]=signed.signedUrl;}}setPublicImageUrls(urls);})();const{data:{subscription}}=supabase.auth.onAuthStateChange((_event,session)=>setSessionEmail(session?.user.email??null));return()=>subscription.unsubscribe();},[]);
 const shown=useMemo(()=>catalog.filter(p=>(category==="Todas"||p.category===category)&&(`${p.name} ${p.sku}`.toLowerCase().includes(query.toLowerCase()))),[catalog,category,query]);
 return <><div className="topline">DRESSED BRAND · MODA AUTORAL · DIADEMA, SP</div><header><a className="logo" href="#">DRESSED<span>®</span></a><nav><a href="#colecao">Coleção</a><a href="#conceito">Conceito</a><a href="#contato">Contato</a></nav><button className="navtag admin-toggle" onClick={()=>{setAdminOpen(!adminOpen);location.hash=!adminOpen?"admin":"";}}>ÁREA DA EQUIPE</button></header>
 {adminOpen?<>{isSupabaseConfigured?(sessionEmail?<AdminPanel userEmail={sessionEmail} onClose={()=>{setAdminOpen(false);location.hash="";}}/>:<LoginPanel/>):<div className="admin-screen"><div className="login-card"><h2>Configuração pendente</h2><p>O projeto Supabase exclusivo da DRESSED ainda não foi conectado. Configure as variáveis indicadas no arquivo .env.example.</p></div></div>}</>:<><section className="hero"><div className="copy"><small>COLEÇÃO AUTORAL · EDIÇÃO ÚNICA</small><h1>A moda não<br/><i>precisa se repetir.</i></h1><p>Criações selecionadas da DRESSED Brand. Cada peça existe em uma única unidade: uma escolha de estilo que não será reproduzida de forma idêntica.</p><a className="cta" href="#colecao">EXPLORAR A COLEÇÃO <ArrowUpRight size={16}/></a></div><div className="art"><div className="shape one"/><div className="shape two"/><b>DRESSED<br/>ONE OF ONE</b><small>001 — 035</small></div><div className="herofoot"><span>DESIGN COM IDENTIDADE</span><span>PEÇAS ÚNICAS, SEM REEDIÇÃO</span><span>2026 / 2027</span></div></section><section className="manifesto" id="conceito"><small>O CONCEITO</small><h2>Uma peça.<br/>Uma identidade.<br/><i>Uma única oportunidade.</i></h2><p>ONE OF ONE reúne criações autorais em unidade única. Cada peça disponível tem sua própria identidade e não será reproduzida em outra unidade idêntica.</p></section><section className="collection" id="colecao"><div className="heading"><div><small>SELEÇÃO DRESSED</small><h2>ONE OF ONE<sup>®</sup></h2></div><p>Peças únicas. Identidade própria.</p></div><div className="tools"><div className="filters">{["Todas",...categories].map(c=><button className={category===c?"active":""} onClick={()=>setCategory(c)} key={c}>{c}</button>)}</div><label><Search size={15}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Buscar peça ou código"/></label></div>{shown.length?<div className="grid">{shown.map(p=><article key={p.id}><div className="photo">{p.images?.[0]?.storage_path?<img src={publicImageUrls[p.images[0].storage_path]} alt={p.images[0].alt_text||p.name}/>:null}<span>{p.sku}</span><b>DRESSED<br/>ONE OF ONE</b><small>UNIDADE ÚNICA</small></div><h3>{p.name}</h3><p>{p.category} · {p.size_label}</p><p>{p.description}</p><strong>{money(p.price_cents)}</strong><a className="product-buy" href={`https://wa.me/${(import.meta.env.VITE_WHATSAPP_NUMBER||"").replace(/\\D/g,"")}?text=${encodeURIComponent(`Olá! Tenho interesse na peça ${p.sku} — ${p.name}, no valor de ${money(p.price_cents)}. Ela ainda está disponível?`) }`} target="_blank" rel="noreferrer">CONSULTAR PELO WHATSAPP <ArrowUpRight size={14}/></a></article>)}</div>:<div className="empty"><span>COLEÇÃO EM PREPARAÇÃO</span><p>As peças serão publicadas após cadastro e conferência de fotos, medidas, preços e disponibilidade pela equipe DRESSED.</p></div>}</section><section className="contact" id="contato"><small>DRESSED BRAND BY VANDA MAYULE</small><h2>Vista o que<br/><i>não se repete.</i></h2><p>Diadema · São Paulo · Brasil</p><a href="https://www.instagram.com/dressedbrand/" target="_blank" rel="noreferrer">ACOMPANHE A MARCA <ArrowUpRight size={16}/></a></section><footer><a className="logo" href="#">DRESSED<span>®</span></a><span>ONE OF ONE · © 2026 DRESSED BRAND</span></footer></>}
 </>;
}
