'use strict';
const AmorApp=(()=>{
  const D=AmorDomain, E=D.escapeHTML, money=n=>Number(n||0).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
  let currentUser=null, admin=false, timer=null, refreshing=false, requestedPayments=false;
  let lastReconcile=0,reconciling=null;
  let startup=Promise.resolve(),emailAccessActive=false,emailAccessVersion=0,closeEmailAccess=null;
  let restoringSession=null,associateSponsorRequest=0;
  let reminderPromptOffered=false;
  let contributionSettings={minimum_associado:30,version:0},contributionSettingsReady=false;
  const pending=new Set();
  const tableState={associado:{page:0,key:''},doador:{page:0,key:''}};
  async function checked(query){const r=await query;if(r.error)throw r.error;return r.data;}
  function fail(e){console.error('Operação não concluída:',e.code||e.name||'erro');toast(e.code==='REVIEW_PAYMENT'?'Conta de teste: não são criadas cobranças reais. Confira os pagamentos fictícios na área de gestão.':e.code==='EMAIL_UNAVAILABLE'?'O envio de e-mail aguarda a configuração da chave Resend no servidor.':e.code==='PAYMENT_UNAVAILABLE'?'O pagamento online está temporariamente indisponível. Aguarde a liberação pela ONG.':navigator.onLine?'Não foi possível concluir. Confira a atualização antes de tentar novamente.':'Sem conexão. Reconecte-se para confirmar esta operação.','err');}
  async function busy(key,fn){if(pending.has(key))return;pending.add(key);const b=g(key);if(b)b.disabled=true;try{return await fn();}catch(e){fail(e);}finally{pending.delete(key);if(b)b.disabled=false;}}
  async function user(){const data=await checked(sb.auth.getUser());if(!data?.user)throw Error('Sem sessão');return data.user;}
  async function isAdmin(){return Boolean(await checked(sb.rpc('amor_is_admin')));}
  function applyContributionSettings(data){
    const amount=D.parseMoney(data?.minimum_associado),version=Number(data?.version);
    if(amount===null||amount<0.01||amount>100000||!Number.isSafeInteger(version)||version<1)throw Error('Invalid contribution settings');
    if(contributionSettingsReady&&version<contributionSettings.version)return contributionSettings;
    contributionSettings={minimum_associado:amount,version};contributionSettingsReady=true;
    for(const label of document.querySelectorAll('[data-minimum-associado]'))label.textContent=money(amount);
    for(const id of ['inp-valor','df-valor']){const input=g(id),editing=id==='inp-valor'?g('view-form')?.classList.contains('active'):g('donor-form-overlay')?.classList.contains('active');if(input&&!input.dataset.userEdited&&(!editing||!input.value.trim()))input.value=amount.toFixed(2).replace('.',',');}
    for(const label of document.querySelectorAll('[data-minimum-doador]'))label.textContent=money(amount);
    return contributionSettings;
  }
  async function loadContributionSettings(){return applyContributionSettings(await checked(sb.rpc('amor_contribution_settings')));}
  async function openMinimumSettings(){
    if(!admin)return toast('Esta configuração é exclusiva da gestão.','err');
    if(g('minimum-settings'))return;
    const overlay=document.createElement('div');overlay.id='minimum-settings';overlay.className='modal-overlay open';
    overlay.innerHTML='<section class="modal minimum-settings-dialog" role="dialog" aria-modal="true" aria-labelledby="minimum-settings-title"><div class="modal-hdr"><h2 class="modal-title" id="minimum-settings-title">Contribuição mínima</h2></div><div class="modal-body"><p id="minimum-settings-scope">Vale para novos associados e doadores. A partir do próximo mês, contribuições abaixo do mínimo serão reajustadas. Valores maiores, o mês atual e pagamentos confirmados serão preservados.</p><label for="minimum-contribution-value">Novo mínimo (R$)</label><input id="minimum-contribution-value" class="fi" type="text" inputmode="decimal" autocomplete="off" maxlength="12" aria-describedby="minimum-settings-scope" disabled><p class="minimum-settings-status" role="status" aria-live="polite">Consultando o valor atual…</p><div class="modal-actions"><button type="button" data-save disabled>Salvar mínimo</button><button type="button" data-close>Cancelar</button></div></div></section>';
    document.body.append(overlay);
    const input=overlay.querySelector('input'),save=overlay.querySelector('[data-save]'),close=overlay.querySelector('[data-close]'),status=overlay.querySelector('[role=status]');
    let revision=null,saving=false;
    close.onclick=()=>{if(!saving)overlay.remove();};overlay.addEventListener('keydown',event=>{if(event.key==='Escape'&&!saving)overlay.remove();});
    save.onclick=async()=>{
      if(saving||revision===null)return;
      const amount=D.parseMoney(input.value);
      if(amount===null||amount<0.01||amount>100000){status.textContent='Informe um valor entre R$ 0,01 e R$ 100.000,00, com até duas casas decimais.';input.setAttribute('aria-invalid','true');input.focus?.();return;}
      input.removeAttribute('aria-invalid');saving=true;save.disabled=true;close.disabled=true;status.textContent='Salvando o novo mínimo…';
      try{
        applyContributionSettings(await checked(sb.rpc('amor_set_minimum_contribution',{p_minimum:amount,p_expected_version:revision})));
        overlay.remove();toast('Mínimo salvo: '+money(contributionSettings.minimum_associado)+'.');await Promise.all([loadAssociados(),loadDoadores()]);
      }catch(error){
        if(error.code==='40001'){
          try{const latest=await loadContributionSettings();revision=latest.version;status.textContent='O mínimo foi alterado para '+money(latest.minimum_associado)+'. Revise o valor digitado e salve novamente.';}
          catch{status.textContent='O mínimo mudou. Feche e abra esta janela para conferir o valor atual.';revision=null;}
        }else status.textContent=error.code==='42501'?'Sua conta não tem permissão para alterar o mínimo.':'Não foi possível confirmar a gravação. Consulte o valor novamente antes de tentar salvar.';
      }finally{saving=false;close.disabled=false;save.disabled=revision===null;}
    };
    try{const settings=await loadContributionSettings();if(!overlay.isConnected)return;revision=settings.version;input.value=settings.minimum_associado.toFixed(2).replace('.',',');input.disabled=false;save.disabled=false;status.textContent='Mínimo atual: '+money(settings.minimum_associado)+'.';input.focus?.();}
    catch{status.textContent='Não foi possível consultar o mínimo. Feche esta janela e tente novamente.';}
  }
  function safeSession(u){return {id:u.id,email:u.email,nome:u.user_metadata?.nome||u.email.split('@')[0]};}
  async function myAssociate(u){
    const rows=await checked(sb.from('associados').select('id').ilike('email',u.email.replace(/[%_\\]/g,'\\$&')).limit(2));
    if(rows.length>1)throw Error('Mais de uma ficha: revisão administrativa necessária');
    return rows[0]||null;
  }
  async function openAssociateArea(){return busy('switch-associate-area',async()=>{
    const u=await user();if(!await myAssociate(u))return toast('Esta conta não possui cadastro de associado.','err');
    currentUser=u;associadoLogado=safeSession(u);doadorLogado=null;
    await carregarDadosAssociado();showView('view-associado');showAssocTab('tab-assoc-inicio');
    maybeOfferReminders();iniciarPolling();
  });}
  async function route(){
    const wasReview=Boolean(window.AmorReview?.active);currentUser=await user();
    await window.AmorReview?.activate(currentUser,sb,async()=>{pararPolling();associadoLogado=null;doadorLogado=null;fichaAssociado=null;fichaDoador=null;reminderPromptOffered=false;lastReconcile=0;await route();});
    if(wasReview||window.AmorReview?.active){contributionSettingsReady=false;await loadContributionSettings();}admin=await isAdmin();
    if(admin)return openAdmin();
    if(window.AmorSponsors&&!(requestedPayments&&await myAssociate(currentUser))&&await window.AmorSponsors.route(currentUser)){await syncNative();return;}
    const donor=await checked(sb.from('doadores').select('*').ilike('email',currentUser.email.replace(/[%_\\]/g,'\\$&')).limit(2));
    if(donor?.length>1)throw Error('Cadastro duplicado: revisão necessária');
    if(donor?.length){doadorLogado=safeSession(currentUser);associadoLogado=null;await carregarDadosDoador();showView('view-doador');}
    else{associadoLogado=safeSession(currentUser);doadorLogado=null;await carregarDadosAssociado();if(fichaAssociado)_redirecionarAposLogin(false);else{showView('view-admin-login');abrirTipoSelect();}}
    if(requestedPayments)openPayments();
    await syncNative();maybeOfferReminders();iniciarPolling();refresh().catch(fail);
  }
  async function openAdmin(){
    admin=await isAdmin();if(!admin)throw Error('Acesso restrito');
    await ensure();showView('view-admin');await Promise.all([loadAssociados(),loadDoadores()]);renderCharts();iniciarPolling();await syncNative();
  }
  async function doAssocLogin(){return busy('btn-assoc-login',async()=>{
    g('assoc-login-err').classList.remove('show');
    try{await checked(sb.auth.signInWithPassword({email:g('assoc-email-login').value.trim().toLowerCase(),password:g('assoc-senha-login').value}));g('assoc-senha-login').value='';await route();}
    catch(e){g('assoc-login-err-msg').textContent='Confira e-mail e senha. Contas antigas precisam ativar o acesso seguro usando o mesmo e-mail.';g('assoc-login-err').classList.add('show');throw e;}
  });}
  async function doCadastro(){return busy('btn-cadastrar',async()=>{
    const nome=g('cad-nome').value.trim(),email=g('cad-email').value.trim().toLowerCase(),password=g('cad-senha').value;
    g('cad-err').classList.remove('show');
    if(nome.length<3||!g('cad-email').checkValidity()||!email||password.length<10||password!==g('cad-senha2').value){g('cad-err-msg').textContent='Informe nome, e-mail válido e uma senha de pelo menos 10 caracteres. As senhas devem coincidir.';g('cad-err').classList.add('show');return;}
    const data=await checked(sb.auth.signUp({email,password,options:{data:{nome},emailRedirectTo:'https://www.ongporamor.top/'}}));
    g('cad-senha').value='';g('cad-senha2').value='';
    g('cad-ok-msg').textContent='Confira seu e-mail para confirmar o acesso. Se já tem cadastro na ONG, use o mesmo e-mail para recuperar seu histórico.';g('cad-ok').classList.add('show');
    if(data.session&&data.user?.email_confirmed_at)await route();
  });}
  async function doLogin(){return busy('admin-sign-in',async()=>{
    await checked(sb.auth.signInWithPassword({email:g('adm-login').value.trim().toLowerCase(),password:g('adm-senha').value}));
    g('adm-senha').value='';currentUser=await user();
    if(!await isAdmin()){await sb.auth.signOut();g('login-err').classList.add('show');return;}
    await openAdmin();
  });}
  async function logout(){
    if(!confirm('Deseja sair do aplicativo?'))return;
    try{await sb.auth.signOut({scope:'local'});}finally{
      if(window.AmorAndroid&&(!nativeAuth||nativeAuth.readAuthSession()!=='null'))AmorAndroid.clear();
      localStorage.removeItem(authStorageKey);
      resetSessionView();
    }
  }
  function resetSessionView(){
    window.AmorSponsors?.reset();
    window.AmorReview?.disable();reminderPromptOffered=false;g('reminder-prompt')?.remove();
    pararPolling();lastReconcile=0;requestedPayments=false;currentUser=null;admin=false;associadoLogado=null;doadorLogado=null;fichaAssociado=null;fichaDoador=null;pagamentosAssociado=[];pagamentosDoador=[];
    associateSponsorRequest++;renderAssociateSponsor(null);
    for(const key of ['assoc_sessao','doador_sessao','assoc_ultima_aba'])localStorage.removeItem(key);
    showView('view-admin-login');switchLoginTab('tab-login');showSessionRestore(null);
    history.replaceState({},'',location.pathname);
  }
  function showSessionRestore(message,allowRetry=false){
    const panel=g('session-restore');
    if(!panel)return;
    panel.hidden=!message;
    panel.querySelector('[role=status]').textContent=message||'';
    panel.querySelector('.session-restore-actions').hidden=!allowRetry;
    g('view-admin-login').querySelector('.login-card').hidden=Boolean(message);
  }
  async function checkAdminMode(){
    if(restoringSession)return restoringSession;
    restoringSession=(async()=>{
      showSessionRestore('Restaurando seu acesso…');
      try{
        const {session}=await checked(sb.auth.getSession());
        if(session)await route();
        else showView('view-admin-login');
        showSessionRestore(null);
      }catch{
        currentUser=null;
        showView('view-admin-login');
        showSessionRestore(navigator.onLine?'Não foi possível abrir sua conta agora. Tente novamente.':'Sem conexão para abrir sua conta. Reconecte-se para continuar.',true);
      }
    })().finally(()=>{restoringSession=null;});
    return restoringSession;
  }
  async function ensure(){return checked(sb.rpc('amor_ensure_my_contributions'));}
  async function carregarDadosAssociado(){
    const login=associadoLogado;if(!login)return;
    const rows=await checked(sb.from('associados').select('*').ilike('email',login.email.replace(/[%_\\]/g,'\\$&')).limit(2));
    if(rows.length>1)throw Error('Mais de uma ficha: revisão administrativa necessária');
    if(login!==associadoLogado)return;
    const profile=rows[0]||null;let payments=[];
    if(profile){await ensure();if(login!==associadoLogado)return;payments=await _buscarTodosPagamentosAssociado(profile.id);}
    if(login!==associadoLogado)return;
    fichaAssociado=profile;pagamentosAssociado=payments;
    renderAreaAssociado();loadAssociateSponsor();await syncNative();
  }
  async function _buscarTodosPagamentosAssociado(id=fichaAssociado?.id){
    if(!id)return [];
    return D.canonical(await pages('pagamentos','*',q=>q.eq('associado_id',id)));
  }
  async function carregarDadosDoador(){
    if(!doadorLogado)return;
    const rows=await checked(sb.from('doadores').select('*').ilike('email',doadorLogado.email.replace(/[%_\\]/g,'\\$&')).limit(2));
    if(rows.length>1)throw Error('Mais de uma ficha: revisão administrativa necessária');
    fichaDoador=rows[0]||null;await ensure();pagamentosDoador=await _buscarPagamentosDoador();renderAreaDoador();await syncNative();
  }
  async function _buscarPagamentosDoador(){if(!fichaDoador)return [];return D.canonical(await pages('pagamentos_doadores','*',q=>q.eq('doador_id',fichaDoador.id)));}
  async function pages(table,columns='*',filter=q=>q){
    const all=[];for(let start=0;;start+=500){const rows=await checked(filter(sb.from(table).select(columns)).order('id').range(start,start+499));all.push(...rows);if(rows.length<500)return all;}
  }
  const listFields='id,numero_associado,nome,cpf,telefone,email,valor_contribuicao,dia_pagamento,forma_pagamento,status,cidade,profissao,created_at,autoriza_comunicacoes';
  async function loadAssociados(){
    if(!admin)throw Error('Acesso restrito');
    const [people,rows]=await Promise.all([pages('associados',listFields),pages('pagamentos')]);
    associados=people;pagamentos={};for(const p of D.canonical(rows))(pagamentos[p.associado_id]??=[]).push(p);
    renderTable();updateKPIs();renderPendencias();
  }
  async function loadDoadores(){
    if(!admin)throw Error('Acesso restrito');
    const [people,rows]=await Promise.all([pages('doadores'),pages('pagamentos_doadores')]);
    doadores=people;pagamentosDoadores={};for(const p of D.canonical(rows))(pagamentosDoadores[p.doador_id]??=[]).push(p);
    renderDoadores();updateKPIs();renderPendencias();
  }
  // Mobile card layout: each cell carries its column name.
  function labelCells(tbody){const labels=[...tbody.closest('table').querySelectorAll('thead th')].map(th=>th.textContent.trim());for(const row of tbody.children){if(row.children.length<2)continue;[...row.children].forEach((cell,i)=>{if(labels[i])cell.dataset.label=labels[i];});}tbody.closest('.table-scroll')?.classList.add('mobile-cards');}
  function openRows(rows,day){return D.canonical(rows).filter(p=>!['pago','cancelado'].includes(p.status)&&D.dueDate(p,day)?.slice(0,7)<=D.month());}
  function renderPeople(kind){
    const assoc=kind==='associado',people=assoc?associados:doadores,ledger=assoc?pagamentos:pagamentosDoadores;
    const query=(g(assoc?'f-busca':'fd-busca')?.value||'').trim().toLocaleLowerCase('pt-BR'),payFilter=g(assoc?'f-pgstatus':'fd-pgstatus')?.value||'',day=assoc?g('f-dia').value:'',status=assoc?g('f-status').value:'';
    const filtered=people.filter(p=>{
      const hasOpen=openRows(ledger[p.id]||[],p.dia_pagamento).length>0;
      return (!query||[p.nome,p.cpf,p.email,p.telefone].some(v=>String(v||'').toLocaleLowerCase('pt-BR').includes(query)))&&(!day||String(p.dia_pagamento)===day)&&(!status||p.status===status)&&(payFilter!=='pendente'||hasOpen)&&(payFilter!=='em_dia'||!hasOpen);
    });
    const state=tableState[kind],key=JSON.stringify([query,payFilter,day,status]);if(key!==state.key){state.page=0;state.key=key;}
    state.page=Math.min(state.page,Math.max(0,Math.ceil(filtered.length/25)-1));
    const badge=g(assoc?'count-badge':'count-badge-doadores');if(badge)badge.textContent=filtered.length;
    const tbody=g(assoc?'table-body':'doadores-body');if(!tbody)return;tbody.textContent='';
    for(const p of filtered.slice(state.page*25,state.page*25+25)){
      const tr=document.createElement('tr'),rows=D.canonical(ledger[p.id]||[]);
      const td=(text)=>{const cell=document.createElement('td');cell.textContent=text;tr.append(cell);return cell;};
      if(assoc)td('#'+String(p.numero_associado||'—').padStart(3,'0'));
      const name=td(p.nome);name.className='td-name';if(assoc){const sub=document.createElement('small');sub.textContent=p.cpf||'';sub.style.display='block';name.append(sub);}
      td(p.telefone||'—');if(!assoc)td(p.email||'—');td('Dia '+(p.dia_pagamento||10));td(money(p.valor_contribuicao));td(p.forma_pagamento||'PIX');if(assoc)td(p.status||'ativo');
      const paymentsCell=td(''),chips=document.createElement('div');paymentsCell.className='person-months';chips.className='pay-month-row';paymentsCell.append(chips);
      for(const m of getMesesDoAno()){
        const payment=rows.find(x=>x.mes_referencia===m);
        if(!payment){const blank=document.createElement('span');blank.textContent=m.slice(5)+' —';blank.className='pay-chip';blank.title='Sem contribuição registrada nesta competência';chips.append(blank);continue;}
        const s=D.status(payment,p.dia_pagamento),b=document.createElement('button');b.type='button';b.className='pay-chip '+(s==='pago'?'paid':s==='atrasado'?'overdue':'pending');b.textContent=m.slice(5)+(s==='pago'?' ✓':s==='cancelado'?' ×':' ○');b.title=`${m}: ${s}. Abrir confirmação de alteração`;b.disabled=s==='cancelado';b.onclick=()=>toggle(kind,p.id,m);chips.append(b);
      }
      const actions=td(''),wrap=document.createElement('div');actions.className='person-actions';wrap.className='actions-cell';actions.append(wrap);
      function action(label,fn,style){const b=document.createElement('button');b.type='button';b.className='btn-sm '+style;b.textContent=label;b.onclick=fn;wrap.append(b);}
      action('Lembrar',()=>cobrar(kind,p.id),'btn-sm-warn');
      if(assoc){action('Editar',()=>openEdit(p.id),'btn-sm-teal');action('Ficha',async()=>{try{const full=await checked(sb.from('associados').select('*').eq('id',p.id).single());Object.assign(p,full);printAssociado(p.id);}catch(e){fail(e);}},'btn-sm-navy');}
      action('Desativar',()=>{if(confirm(`Desativar ${p.nome}? O histórico será preservado.`))archive(kind,p.id);},'btn-sm-red');
      tbody.append(tr);
    }
    if(!filtered.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=9;td.textContent='Nenhum cadastro corresponde aos filtros.';tr.append(td);tbody.append(tr);}
    labelCells(tbody);
    let nav=g(`pagination-${kind}`);if(!nav){nav=document.createElement('nav');nav.id=`pagination-${kind}`;nav.className='table-pagination';nav.setAttribute('aria-label','Páginas de '+(assoc?'associados':'doadores'));tbody.closest('table').parentElement.after(nav);}
    nav.textContent='';const prev=document.createElement('button'),next=document.createElement('button'),label=document.createElement('span');prev.textContent='Anterior';prev.disabled=state.page===0;prev.onclick=()=>{state.page--;renderPeople(kind);};next.textContent='Próxima';next.disabled=(state.page+1)*25>=filtered.length;next.onclick=()=>{state.page++;renderPeople(kind);};label.textContent=`Página ${state.page+1} de ${Math.max(1,Math.ceil(filtered.length/25))}`;nav.append(prev,label,next);nav.hidden=filtered.length<=25;
    const alert=g('pending-alert');if(assoc&&alert)alert.style.display='none';
  }
  function updateKPIs(){
    const text=(id,value)=>{if(g(id))g(id).textContent=value;};
    const a=associados.filter(p=>p.status==='ativo'),d=doadores.filter(p=>p.status==='ativo');
    const expected=people=>people.reduce((sum,p)=>sum+Number(p.valor_contribuicao||0),0);
    const outstanding=(people,ledger)=>people.flatMap(p=>openRows(ledger[p.id]||[],p.dia_pagamento));
    const ap=outstanding(a,pagamentos),dp=outstanding(d,pagamentosDoadores);
    text('kpi-total',associados.length);text('kpi-ativos',`${a.length} ativos`);text('kpi-receita',money(expected(a)));text('kpi-pend',money(ap.reduce((s,p)=>s+Number(p.valor||0),0)));text('kpi-npend',`${a.filter(p=>openRows(pagamentos[p.id]||[],p.dia_pagamento).length).length} associados`);text('kpi-ticket',money(a.length?expected(a)/a.length:0));
    text('kpi-d-total',doadores.length);text('kpi-d-ativos',`${d.length} ativos`);text('kpi-d-receita',money(expected(d)));text('kpi-d-pend',money(dp.reduce((s,p)=>s+Number(p.valor||0),0)));text('kpi-d-npend',`${d.filter(p=>openRows(pagamentosDoadores[p.id]||[],p.dia_pagamento).length).length} doadores`);text('kpi-total-geral',money(expected(a)+expected(d)));text('kpi-rcpt','previsão, sujeita ao recebimento');
  }
  function renderPendencias(){
    for(const [kind,people,ledger,id] of [['associado',associados,pagamentos,'pend-body'],['doador',doadores,pagamentosDoadores,'pend-body-doadores']]){
      const tbody=g(id);if(!tbody)continue;tbody.textContent='';
      const entries=people.filter(p=>p.status==='ativo').flatMap(p=>openRows(ledger[p.id]||[],p.dia_pagamento).filter(x=>D.dueDate(x,p.dia_pagamento)<=D.today()).map(payment=>({p,payment}))).sort((a,b)=>D.dueDate(a.payment,a.p.dia_pagamento).localeCompare(D.dueDate(b.payment,b.p.dia_pagamento)));
      for(const {p,payment} of entries.slice(0,15)){
        const row=document.createElement('tr');for(const value of [p.nome,p.telefone||'—',money(payment.valor),D.dueDate(payment,p.dia_pagamento).split('-').reverse().join('/')]){const cell=document.createElement('td');cell.textContent=value;row.append(cell);}
        const cell=document.createElement('td'),button=document.createElement('button');button.className='btn-sm btn-sm-warn';button.textContent='Preparar lembrete';button.onclick=()=>cobrar(kind,p.id);cell.append(button);row.append(cell);tbody.append(row);
      }
      if(!entries.length){const row=document.createElement('tr'),cell=document.createElement('td');cell.colSpan=5;cell.textContent='Nenhuma contribuição vencida ou com vencimento hoje.';row.append(cell);tbody.append(row);}
      labelCells(tbody);
    }
  }
  function printProfile(id){
    const p=associados.find(x=>x.id===id);if(!p)return;
    const fields=[['Nome',p.nome],['CPF',p.cpf],['Nascimento',p.data_nascimento],['RG',p.rg],['Telefone',p.telefone],['E-mail',p.email],['Logradouro',p.logradouro],['Número',p.numero],['Complemento',p.complemento],['Bairro',p.bairro],['Cidade',p.cidade],['UF',p.uf],['CEP',p.cep],['Contribuição',money(p.valor_contribuicao)],['Vencimento','Dia '+p.dia_pagamento],['Pagamento',p.forma_pagamento],['Status',p.status]];
    printSheet('Ficha de associado',fields,p.assinatura_data);
  }
  function printSheet(title,fields,signature){
    g('print-sheet')?.remove();const sheet=document.createElement('article');sheet.id='print-sheet';
    const logo=document.createElement('img');logo.src='assets/por-amor-logo.png';logo.alt='Associação Por Amor';logo.className='print-logo';sheet.append(logo);
    const heading=document.createElement('h1');heading.textContent='ONG Por Amor — '+title;sheet.append(heading);
    const table=document.createElement('table');for(const [label,value] of fields){const row=document.createElement('tr'),th=document.createElement('th'),td=document.createElement('td');th.textContent=label;td.textContent=value||'________________________________';row.append(th,td);table.append(row);}sheet.append(table);
    if(typeof signature==='string'&&/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signature)&&signature.length<=300000){const img=document.createElement('img');img.src=signature;img.alt='Assinatura registrada na ficha';img.style.maxWidth='300px';sheet.append(img);}
    document.body.append(sheet);document.body.classList.add('print-mode');if(window.AmorAndroid)AmorAndroid.printPage();else window.print();
  }
  function printBlank(){
    if(!admin)return toast('Acesso restrito à gestão.','err');
    const url='https://www.ongporamor.top/assets/ficha-associacao.pdf?v=20261017';
    if(window.AmorAndroid)AmorAndroid.openExternal(url);else window.open(url,'_blank','noopener,noreferrer');
  }
  function printCurrent(){document.body.classList.remove('print-mode');if(window.AmorAndroid)AmorAndroid.printPage();else window.print();}
  async function submitForm(){return busy('submit-ficha',async()=>{
    await loadContributionSettings();
    if(![1,2,3].every(validatePage)||!hasSigned||!g('t-lgpd').checked)return toast('Revise os dados obrigatórios, a autorização e a assinatura.','err');
    currentUser=await user();const city=g('inp-cidade').value.split(' / ');
    const payload={nome:g('inp-nome').value.trim(),email:currentUser.email,cpf:g('inp-cpf').value.replace(/\D/g,''),data_nascimento:parseDate(g('inp-nasc').value),rg:g('inp-rg').value,estado_civil:g('inp-ecivil').value,profissao:g('inp-prof').value,cep:g('inp-cep').value,logradouro:g('inp-log').value,numero:g('inp-num').value,complemento:g('inp-comp').value,bairro:g('inp-bairro').value,cidade:city[0].trim(),uf:city[1]?.trim()||'',telefone:g('inp-tel').value,valor_contribuicao:D.parseMoney(g('inp-valor').value),dia_pagamento:Number(g('inp-dia').value),forma_pagamento:document.querySelector('input[name="pag"]:checked')?.value||'PIX',autoriza_lgpd:true,autoriza_imagem:g('t-img').checked,autoriza_comunicacoes:g('t-com').checked,assinatura_tipo:'desenho',assinatura_data:sigCanvas.toDataURL(),status:'ativo'};
    if(!D.validCPF(payload.cpf)||payload.valor_contribuicao===null||payload.valor_contribuicao<contributionSettings.minimum_associado)return toast('Confira o CPF e o mínimo de '+money(contributionSettings.minimum_associado)+'.','err');
    await checked(sb.from('associados').insert(payload).select('id').single());
    await carregarDadosAssociado();showView('view-associado');maybeOfferReminders();toast('Ficha salva! Sua contribuição já está disponível.');
  });}
  async function submitDonorForm(){return busy('btn-donor-submit',async()=>{
    currentUser=await user();await loadContributionSettings();const valor=D.parseMoney(g('df-valor').value),day=Number(g('df-dia').value);
    if(valor===null||valor<contributionSettings.minimum_associado)return toast('A contribuição mínima é '+money(contributionSettings.minimum_associado)+'.','err');
    if(g('df-nome').value.trim().length<3||g('df-tel').value.replace(/\D/g,'').length<10||day<1||day>28)throw Error('Dados inválidos');
    await checked(sb.from('doadores').insert({nome:g('df-nome').value.trim(),email:currentUser.email,telefone:g('df-tel').value,dia_pagamento:day,forma_pagamento:g('df-pgto').value||'PIX',valor_contribuicao:valor,status:'ativo'}).select('id').single());
    fecharDonorForm();doadorLogado=safeSession(currentUser);associadoLogado=null;await carregarDadosDoador();showView('view-doador');maybeOfferReminders();toast('Cadastro salvo. Obrigado por fazer parte!');
  });}
  async function gateway(path,body){
    if(window.AmorReview?.active)return window.AmorReview.gateway(path,body);
    if(!navigator.onLine)throw Error('Sem conexão');
    const {session}=await checked(sb.auth.getSession());if(!session)throw Error('Sem sessão');
    const r=await fetch(`${MP_PROXY_URL}${path}`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${session.access_token}`},body:JSON.stringify(body||{}),signal:AbortSignal.timeout(20000)});
    const data=await r.json();if(!r.ok){const error=Error(data.error||'Operação indisponível');if(r.status===503)error.code=path==='/lembrar'?'EMAIL_UNAVAILABLE':'PAYMENT_UNAVAILABLE';throw error;}return data;
  }
  function external(url){
    const u=new URL(url);if(u.protocol!=='https:'||!/(^|\.)(mercadopago\.com\.br|mercadopago\.com)$/.test(u.hostname))throw Error('Link de pagamento inválido');
    if(window.AmorAndroid)AmorAndroid.openExternal(u.href);else location.assign(u.href);
  }
  async function pay(kind,id,months){return busy('payment',async()=>{
    if(g('transparent-checkout'))return;
    const details=await gateway('/checkout/iniciar',{kind,id,months});let intent=details.intent,poll=null,closed=false;
    const overlay=document.createElement('div');overlay.id='transparent-checkout';overlay.className='modal-overlay open';
    overlay.innerHTML='<section class="modal checkout-dialog" role="dialog" aria-modal="true" aria-labelledby="checkout-title"><div class="modal-hdr"><h2 class="modal-title" id="checkout-title">Pagar contribuição</h2></div><div class="modal-body"><p data-summary></p><p role="status" aria-live="polite">Escolha como deseja contribuir.</p><div data-methods class="modal-actions"><button type="button" data-pix>Pix</button><button type="button" data-card>Cartão de crédito à vista</button></div><div data-content></div><div class="modal-actions"><button type="button" data-close>Voltar ao extrato</button></div></div></section>';
    const status=overlay.querySelector('[role=status]'),content=overlay.querySelector('[data-content]'),methods=overlay.querySelector('[data-methods]');
    overlay.querySelector('[data-summary]').textContent=money(details.amount)+' · '+months.map(m=>m.split('-').reverse().join('/')).join(', ');
    function close(){closed=true;if(poll)clearInterval(poll);overlay.remove();}
    overlay.querySelector('[data-close]').onclick=close;
    overlay.addEventListener('keydown',event=>{if(event.key==='Escape')close();});
    async function update(result){
      if(closed)return;
      if(result.intent)intent=result.intent;
      if(result.status==='approved'){status.textContent='Pagamento confirmado. Obrigado pelo apoio! O comprovante será enviado por e-mail.';methods.hidden=true;content.textContent='';if(poll)clearInterval(poll);lastReconcile=0;await refresh();return;}
      if(['rejected','cancelled'].includes(result.status)){status.textContent='Pagamento não aprovado. Volte ao extrato para escolher outra forma de pagamento.';if(poll)clearInterval(poll);return;}
      status.textContent='Aguardando pagamento. A confirmação será conferida no servidor.';
      if(result.pix&&content.querySelector('textarea')?.value!==result.pix.code){
        methods.hidden=true;content.textContent='';
        if(/^[A-Za-z0-9+/=]+$/.test(result.pix.image||'')){const img=document.createElement('img');img.alt='QR Code Pix desta contribuição';img.src='data:image/png;base64,'+result.pix.image;img.className='checkout-qr';content.append(img);}
        const label=document.createElement('label');label.htmlFor='checkout-pix-code';label.textContent='Pix Copia e Cola';content.append(label);
        const code=document.createElement('textarea');code.id='checkout-pix-code';code.readOnly=true;code.value=result.pix.code||'';content.append(code);
        const copy=document.createElement('button');copy.type='button';copy.textContent='Copiar código Pix';copy.onclick=async()=>{try{await navigator.clipboard.writeText(code.value);toast('Código Pix copiado.');}catch{code.select();if(document.execCommand('copy'))toast('Código Pix copiado.');else toast('Selecione e copie o código acima.');}};content.append(copy);
        if(result.expires_at){const expiry=document.createElement('p');expiry.textContent='Válido até '+new Date(result.expires_at).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})+'. Pague pelo aplicativo do seu banco.';content.append(expiry);}
      }
    }
    const consult=async()=>{if(!overlay.isConnected){close();return;}if(closed||document.hidden||!navigator.onLine)return;try{await update(await gateway('/checkout/consultar',{intent}));}catch{if(!closed)status.textContent='Não foi possível consultar agora. Seu pagamento pode estar em processamento. Atualize o extrato antes de tentar novamente.';}};
    overlay.querySelector('[data-pix]').onclick=async()=>{
      const buttons=[...methods.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);status.textContent='Gerando seu Pix…';
      try{await update(await gateway('/checkout/pagar',{intent,method:'pix'}));const check=document.createElement('button');check.textContent='Já paguei · conferir';check.type='button';check.onclick=consult;content.append(check);poll=setInterval(consult,10000);}
      catch{status.textContent='Não foi possível gerar o Pix. Confira seu extrato antes de tentar novamente.';buttons.forEach(b=>b.disabled=b.hasAttribute('data-card')&&!details.public_key);}
    };
    const card=overlay.querySelector('[data-card]');card.disabled=!details.public_key;
    if(!details.public_key)card.title='Pagamento com cartão aguardando configuração pela ONG.';
    card.onclick=()=>{if(window.AmorAndroid){if(!AmorAndroid.startCardPayment)return toast('Atualize o aplicativo para usar o cartão dentro do app.','err');AmorAndroid.startCardPayment(intent);close();}else location.assign('cartao.html#intent='+encodeURIComponent(intent));};
    document.body.append(overlay);overlay.querySelector('[data-pix]').focus?.();
  });}
  async function reconcile(force=false){
    if(reconciling)return reconciling;
    if(!currentUser||admin||!navigator.onLine||(!force&&Date.now()-lastReconcile<300000))return {processed:0,reviews:0};
    lastReconcile=Date.now();reconciling=gateway('/sincronizar');
    try{return await reconciling;}finally{reconciling=null;}
  }
  async function sincronizar(){return busy('sync-payments',async()=>{const result=admin?await gateway('/sincronizar'):await reconcile(true);await refresh();toast(result.reviews?'Há pagamento aguardando conferência da gestão.':'Extrato atualizado com as confirmações recebidas.');});}
  async function toggle(kind,id,month){return busy(`pay-${id}-${month}`,async()=>{
    if(!admin||!await isAdmin())throw Error('Acesso restrito');
    const rows=kind==='associado'?pagamentos[id]||[]:pagamentosDoadores[id]||[],old=rows.find(p=>p.mes_referencia===month);
    const next=old?.status==='pago'?'pendente':'pago';
    if(!confirm(`${next==='pago'?'Confirmar recebimento':'Reabrir contribuição'} de ${month}? Esta alteração ficará no histórico da gestão.`))return;
    await checked(sb.rpc('amor_set_payment_status',{p_kind:kind,p_id:id,p_month:month,p_status:next}));
    if(kind==='associado')await loadAssociados();else await loadDoadores();toast(window.AmorReview?.active?'Alteração registrada apenas nos dados fictícios.':'Alteração confirmada pelo banco.');
  });}
  async function saveEdit(){return busy('save-edit',async()=>{
    if(!admin||!editingId)throw Error('Acesso restrito');
    await loadContributionSettings();
    const value=D.parseMoney(g('edit-valor').value),day=Number(g('edit-dia').value),original=associados.find(person=>person.id===editingId);
    if(value===null||!D.validCPF(g('edit-cpf').value)||day<1||day>28)throw Error('Dados inválidos');
    if(value!==D.parseMoney(original?.valor_contribuicao)&&value<contributionSettings.minimum_associado)return toast('O novo valor deve ser de pelo menos '+money(contributionSettings.minimum_associado)+'. O valor anterior pode ser mantido.','err');
    await checked(sb.from('associados').update({nome:g('edit-nome').value.trim(),cpf:g('edit-cpf').value.replace(/\D/g,''),telefone:g('edit-tel').value,email:g('edit-email').value.trim().toLowerCase(),profissao:g('edit-prof').value,valor_contribuicao:value,dia_pagamento:day,forma_pagamento:g('edit-pgto').value,status:g('edit-status').value}).eq('id',editingId).select('id').single());
    closeEdit();await loadAssociados();toast('Cadastro atualizado. O histórico financeiro foi preservado.');
  });}
  async function archive(kind,id){return busy('archive',async()=>{if(!admin)throw Error('Acesso restrito');await checked(sb.from(kind==='associado'?'associados':'doadores').update({status:'inativo'}).eq('id',id).select('id').single());closeDelete();await refresh();toast('Cadastro desativado. O histórico continua disponível.');});}
  async function cobrar(kind,id){
    if(window.AmorReview?.active)return toast('Conta de teste: nenhum lembrete é enviado a pessoas reais.');
    const profile=(kind==='associado'?associados:doadores).find(p=>p.id===id);if(!profile)return;
    const rows=D.canonical(kind==='associado'?pagamentos[id]||[]:pagamentosDoadores[id]||[]).filter(p=>!['pago','cancelado'].includes(p.status)&&D.dueDate(p,profile.dia_pagamento)<=D.today());
    if(!rows.length)return toast('Não há contribuição vencida ou com vencimento hoje.');
    const title=g('modal-cobranca').querySelector('.modal-title');if(title)title.textContent='Contribuição a conferir';g('modal-cobranca').classList.add('open');
    g('msg-template').textContent=`Olá, ${profile.nome.split(' ')[0]}! Há ${rows.length} contribuição(ões) a conferir na ONG Por Amor. Consulte seu extrato em https://www.ongporamor.top/ . Se já pagou, atualize a confirmação no aplicativo. Obrigado pelo apoio!`;
    let phone=String(profile.telefone||'').replace(/\D/g,'');if(phone.length===10||phone.length===11)phone='55'+phone;
    const wa=g('btn-wa-send'),email=g('btn-email-send'),communicationsAllowed=profile.autoriza_comunicacoes!==false;wa.disabled=!communicationsAllowed||!/^55\d{10,11}$/.test(phone);
    if(!communicationsAllowed)g('msg-template').textContent='Este associado optou por não receber comunicados por WhatsApp e e-mail. Respeite a preferência registrada no cadastro.';
    wa.onclick=()=>{const url='https://wa.me/'+phone+'?text='+encodeURIComponent(g('msg-template').textContent);if(window.AmorAndroid)AmorAndroid.openExternal(url);else window.open(url,'_blank','noopener,noreferrer');};
    email.disabled=!communicationsAllowed||!profile.email;email.onclick=()=>busy('btn-email-send',async()=>{const result=await gateway('/lembrar',{kind,id});toast(result.already_sent?'Já há um lembrete registrado hoje. Ele não será duplicado.':'Lembrete registrado para envio por e-mail.');});
  }
  async function loadMPFinanceiro(){return busy('finance',async()=>{
    if(!admin)throw Error('Acesso restrito');const r=await gateway('/financeiro');mpPayments=r.results||[];mpBalance=r.balance;
    const balance=g('mp-saldo');if(balance){
      const available=Number.isFinite(r.balance?.available);balance.textContent=available?money(r.balance.available):'Não consultado';
      let help=g('mp-balance-help');if(!help){help=document.createElement('p');help.id='mp-balance-help';help.className='balance-help';balance.parentElement.append(help);}
      help.textContent=available?'Saldo disponível informado pelo Mercado Pago em '+new Date(r.balance.checked_at).toLocaleString('pt-BR'):
        r.balance?.reason==='provider_403'?'O Mercado Pago recusou a consulta de saldo (HTTP 403). Os pagamentos continuam funcionando. Solicite ao suporte do Mercado Pago a confirmação de acesso ao saldo por API para esta integração.':
        r.balance?.reason==='provider_401'?'O Mercado Pago não autorizou a consulta de saldo. A gestão precisa conferir a credencial da integração.':'A consulta de saldo está temporariamente indisponível. Confira o saldo no Mercado Pago e tente atualizar novamente.';
      balance.title=help.textContent;
    }renderMPPayments();
  });}
  function renderPayments(kind){
    const profile=kind==='associado'?fichaAssociado:fichaDoador,rows=D.canonical(kind==='associado'?pagamentosAssociado:pagamentosDoador);
    const box=g(kind==='associado'?'assoc-pay-list':'doador-pay-list');if(!box)return;
    const summary=g(kind==='associado'?'assoc-pay-resumo':'doador-pay-resumo');
    if(summary)summary.textContent=`${rows.filter(p=>p.status==='pago').length} pago(s) · ${rows.filter(p=>!['pago','cancelado'].includes(p.status)).length} em aberto`;
    box.innerHTML='<p class="payment-help">Escolha a contribuição e toque em <strong>Pagar contribuição</strong>. A confirmação aparece após a validação do pagamento. PIX por chave depende da conferência da ONG.</p>';
    if(!rows.length){box.insertAdjacentHTML('beforeend','<p>Nenhuma contribuição registrada.</p>');return;}
    const sorted=[...rows].sort((a,b)=>Number(['pago','cancelado'].includes(a.status))-Number(['pago','cancelado'].includes(b.status))||a.mes_referencia.localeCompare(b.mes_referencia));
    for(const p of sorted){
      const status=D.status(p,profile?.dia_pagamento),due=D.dueDate(p,profile?.dia_pagamento),label={pago:'Pago',cancelado:'Cancelado',atrasado:'Atrasado',pendente:'Pendente'}[status];
      const el=document.createElement('article');el.className=`pay-item ${status==='pago'?'pago':status==='atrasado'?'vencido':'pendente'}`;
      el.innerHTML=`<div style="flex:1"><strong>${E(p.mes_referencia.split('-').reverse().join('/'))} · ${label}</strong><p>Vencimento: ${E(due?.split('-').reverse().join('/')||'A conferir')}</p></div><strong>${money(p.valor)}</strong>`;
      if(!['pago','cancelado'].includes(status)){const b=document.createElement('button');b.className='btn-mp-pagar';b.textContent='Pagar contribuição';b.onclick=()=>pay(kind,profile.id,[p.mes_referencia]);el.append(b);}
      box.append(el);
    }
  }
  function renderAssociateSponsor(contribution,error=false){
    const card=g('assoc-sponsor-card'),panel=g('assoc-sponsor-payments');
    const signup=g('view-associado').querySelector('[data-start-sponsorship]');
    if(signup)signup.hidden=Boolean(contribution)||error;
    card.hidden=!contribution;panel.hidden=!contribution&&!error;panel.replaceChildren();
    if(panel.hidden)return;
    const section=document.createElement('div');section.className='assoc-section-body';
    const heading=document.createElement('h3');heading.className='assoc-charge-heading';heading.textContent='Patrocínio da empresa';
    section.append(heading);
    const details=document.createElement('p');
    if(error){
      details.textContent='Não foi possível consultar o patrocínio. Toque em Atualizar para tentar novamente.';
    }else{
      const {name,amount,status}=contribution;
      g('assoc-sponsor-value').textContent=amount===null?status:money(amount);
      g('assoc-sponsor-status').textContent=amount===null?name:status;
      details.textContent=[name,amount===null?null:money(amount),status].filter(Boolean).join(' · ');
    }
    section.append(details);
    if(contribution){
      const button=document.createElement('button');button.type='button';button.className='btn-mp-pagar';
      button.textContent='Abrir meu patrocínio';
      button.onclick=()=>busy('assoc-open-sponsor',async()=>{
        button.disabled=true;
        try{await window.AmorSponsors.begin(true);}finally{button.disabled=false;}
      });
      section.append(button);
    }
    panel.append(section);
  }
  async function loadAssociateSponsor(){
    const account=currentUser?.id,profile=fichaAssociado?.id,request=++associateSponsorRequest;
    if(!account||!profile||!window.AmorSponsors?.contribution){renderAssociateSponsor(null);return;}
    const isCurrent=()=>request===associateSponsorRequest&&currentUser?.id===account&&fichaAssociado?.id===profile;
    try{
      const contribution=await window.AmorSponsors.contribution();
      if(isCurrent())renderAssociateSponsor(contribution);
    }catch{
      if(isCurrent())renderAssociateSponsor(null,true);
    }
  }
  async function syncNative(){
    if(!window.AmorAndroid)return;
    try{
      const {session}=await checked(sb.auth.getSession());if(!session)return;
      const snapshot=await checked(sb.rpc('amor_reminder_snapshot'));
      AmorAndroid.sync(JSON.stringify({snapshot,access_token:session.access_token}));
    }catch{/* A falha dos lembretes não interrompe a sessão. */}
  }
  async function refresh(){
    if(refreshing||document.hidden||!navigator.onLine)return;refreshing=true;
    loadContributionSettings().catch(()=>{});
    try{try{await reconcile();}catch{/* Still load confirmed database entries if the provider is unavailable. */}if(admin&&g('view-admin').classList.contains('active'))await Promise.all([loadAssociados(),loadDoadores()]);else if(associadoLogado)await carregarDadosAssociado();else if(doadorLogado)await carregarDadosDoador();}
    finally{refreshing=false;}
  }
  function iniciarPolling(){if(timer||!currentUser||document.hidden)return;timer=setInterval(()=>refresh().catch(fail),60000);}
  function pararPolling(){if(timer)clearInterval(timer);timer=null;}
  function showRecovery(){
    if(g('recovery-password'))return;
    const overlay=document.createElement('div');overlay.id='password-recovery';overlay.className='modal-overlay open';
    overlay.innerHTML='<section class="modal password-reset-dialog" role="dialog" aria-modal="true" aria-labelledby="recovery-title"><div class="modal-hdr"><h2 class="modal-title" id="recovery-title">Definir nova senha</h2></div><form class="modal-body"><p>Digite a nova senha duas vezes para confirmar.</p><label for="recovery-password">Nova senha</label><div class="password-reset-field"><input id="recovery-password" type="password" autocomplete="new-password" minlength="10" required class="fi" aria-describedby="recovery-help"><button type="button" data-toggle="recovery-password" aria-label="Mostrar nova senha" aria-pressed="false"><i class="fas fa-eye" aria-hidden="true"></i></button></div><p id="recovery-help">Use pelo menos 10 caracteres.</p><label for="recovery-confirm">Repetir nova senha</label><div class="password-reset-field"><input id="recovery-confirm" type="password" autocomplete="new-password" minlength="10" required class="fi"><button type="button" data-toggle="recovery-confirm" aria-label="Mostrar confirmação da senha" aria-pressed="false"><i class="fas fa-eye" aria-hidden="true"></i></button></div><p role="status" aria-live="polite"></p><div class="modal-actions"><button type="submit" data-save>Salvar nova senha</button><button type="button" data-cancel>Agora não</button></div></form></section>';
    const password=gIn('recovery-password'),confirmation=gIn('recovery-confirm'),status=overlay.querySelector('[role=status]'),save=overlay.querySelector('[data-save]'),cancel=overlay.querySelector('[data-cancel]');
    function gIn(id){return overlay.querySelector('#'+id);}
    const clear=()=>{password.value='';confirmation.value='';overlay.remove();};cancel.onclick=clear;
    for(const button of overlay.querySelectorAll('[data-toggle]'))button.onclick=()=>{const input=gIn(button.dataset.toggle),visible=input.type==='password';input.type=visible?'text':'password';button.setAttribute('aria-pressed',String(visible));button.setAttribute('aria-label',(visible?'Ocultar ':'Mostrar ')+(input===password?'nova senha':'confirmação da senha'));button.querySelector('i').className=visible?'fas fa-eye-slash':'fas fa-eye';};
    overlay.querySelector('form').onsubmit=event=>{event.preventDefault();return busy('recover-password',async()=>{
      if(password.value.length<10){status.textContent='Use pelo menos 10 caracteres na nova senha.';password.focus?.();return;}
      if(password.value!==confirmation.value){status.textContent='As senhas não coincidem. Confira os dois campos.';confirmation.focus?.();return;}
      save.disabled=true;cancel.disabled=true;status.textContent='Salvando nova senha…';
      try{await checked(sb.auth.updateUser({password:password.value}));clear();toast('Senha atualizada.');await route();}
      catch(error){status.textContent='Não foi possível alterar a senha. Tente novamente.';throw error;}
      finally{save.disabled=false;cancel.disabled=false;}
    });};
    document.body.append(overlay);password.focus?.();
  }
  async function recover(){return busy('recover-access',async()=>{const email=g('assoc-email-login').value.trim().toLowerCase();if(!email||!g('assoc-email-login').checkValidity())return toast('Preencha o e-mail acima.','err');await checked(sb.auth.resetPasswordForEmail(email,{redirectTo:'https://www.ongporamor.top/?type=recovery'}));toast('Se a conta existir, você receberá as instruções por e-mail.');});}
  function openPayments(){requestedPayments=true;if(fichaAssociado){showAssocTab('tab-assoc-pagamentos');requestedPayments=false;}else if(fichaDoador){showDoadorTab('tab-doador-pagamentos');requestedPayments=false;}}
  function reminderState(){try{return window.AmorAndroid?.getNotificationState?JSON.parse(AmorAndroid.getNotificationState()):{enabled:false,system_allowed:true};}catch{return {enabled:false,system_allowed:false};}}
  function activateReminders(){AmorAndroid.enableNotifications();syncNative().catch(()=>{});}
  function notificationStateChanged(){
    const state=reminderState();
    for(const card of document.querySelectorAll('[data-reminder-control]')){
      const status=card.querySelector('[role=status]');status.textContent=state.enabled?'Ativadas':'Desativadas';
      card.querySelector('[data-enable]').hidden=state.enabled;card.querySelector('[data-disable]').hidden=!state.enabled;
    }
    const prompt=g('reminder-prompt');if(prompt){if(state.enabled)prompt.remove();else prompt.querySelector('[role=status]').textContent='Se a permissão não aparecer, toque em Ativar para abrir os ajustes de notificações do celular.';}
  }
  function maybeOfferReminders(){
    if(!window.AmorAndroid||admin||emailAccessActive||reminderPromptOffered||!((fichaAssociado&&g('view-associado').classList.contains('active'))||(fichaDoador&&g('view-doador').classList.contains('active'))))return;
    notificationStateChanged();if(reminderState().enabled)return;
    reminderPromptOffered=true;
    const overlay=document.createElement('div');overlay.id='reminder-prompt';overlay.className='modal-overlay open';
    overlay.innerHTML='<section class="modal reminder-prompt" role="dialog" aria-modal="true" aria-labelledby="reminder-prompt-title"><div class="modal-body"><div class="reminder-prompt-icon" aria-hidden="true"><i class="fas fa-bell"></i></div><h2 id="reminder-prompt-title">Quer receber lembretes?</h2><p>Receba lembretes de contribuição, confirmações de pagamento e avisos da gestão. Os lembretes são limitados a um por dia. Com conexão, o celular também pode receber push do servidor; sem internet, os lembretes locais usam a última atualização.</p><p role="status" aria-live="polite">Ao ativar, este aparelho será vinculado à sua conta para receber os avisos. Você pode desativar quando quiser.</p><div class="modal-actions"><button type="button" data-activate>Ativar notificações</button><button type="button" data-later>Agora não</button></div></div></section>';
    overlay.querySelector('[data-activate]').onclick=activateReminders;
    overlay.querySelector('[data-later]').onclick=()=>overlay.remove();
    overlay.addEventListener('keydown',event=>{if(event.key==='Escape')overlay.remove();});
    document.body.append(overlay);overlay.querySelector('[data-activate]').focus?.();
  }
  async function openEmailAccess(payload){
    if(!window.AmorAndroid||!payload||!['email','recovery'].includes(payload.type)||!/^[A-Za-z0-9_-]{20,512}$/.test(payload.token_hash||''))return false;
    const version=++emailAccessVersion;closeEmailAccess?.();emailAccessActive=true;
    let token=payload.token_hash;const type=payload.type,requestId=String(payload.request_id||'');
    await startup;if(version!==emailAccessVersion)return false;
    const overlay=document.createElement('div');overlay.id='native-email-access';overlay.className='modal-overlay open';
    overlay.innerHTML='<section class="modal native-email-dialog" role="dialog" aria-modal="true" aria-labelledby="native-email-title"><div class="modal-hdr"><h2 class="modal-title" id="native-email-title">Acesso seguro</h2></div><div class="modal-body"><p role="status" aria-live="polite">Continue apenas se você solicitou este acesso por e-mail.</p><div class="modal-actions"><button type="button" data-continue>Continuar no aplicativo</button><button type="button" data-cancel>Cancelar</button></div></div></section>';
    const next=overlay.querySelector('[data-continue]'),cancel=overlay.querySelector('[data-cancel]'),message=overlay.querySelector('[role=status]');
    overlay.querySelector('h2').textContent=type==='recovery'?'Recuperar acesso':'Confirme seu acesso';
    if(type==='recovery')next.textContent='Continuar para criar nova senha';
    let submitting=false;
    function finish(){token=null;overlay.remove();if(closeEmailAccess===finish){closeEmailAccess=null;emailAccessActive=false;}AmorAndroid.emailAccessHandled?.(requestId);}
    closeEmailAccess=finish;cancel.onclick=()=>{if(!submitting)finish();};
    overlay.addEventListener('keydown',event=>{if(event.key==='Escape'&&!submitting)finish();});
    next.onclick=async()=>{
      if(submitting||!token)return;
      if(!navigator.onLine){message.textContent='Conecte-se à internet e toque em continuar novamente.';return;}
      submitting=true;next.disabled=true;cancel.disabled=true;message.textContent='Validando seu acesso…';
      const credential=token;token=null;
      try{
        const data=await checked(sb.auth.verifyOtp({token_hash:credential,type}));
        if(!data?.session?.access_token||!data.session.refresh_token)throw Error('Missing session');
        // Replace the previous identity before restoring/syncing any native session.
        if(AmorAndroid.acceptEmailSession&&!AmorAndroid.acceptEmailSession(JSON.stringify({access_token:data.session.access_token,refresh_token:data.session.refresh_token,expires_at:data.session.expires_at}),requestId))throw Error('Session not saved');
        await route();if(type==='recovery')showRecovery();finish();if(type!=='recovery')maybeOfferReminders();
      }catch(error){
        message.textContent=navigator.onLine?'Não foi possível concluir o acesso. O link pode estar expirado ou já ter sido usado. Feche esta janela e solicite um novo e-mail.':'A conexão caiu. Feche esta janela e solicite um novo e-mail quando estiver conectado.';
        submitting=false;cancel.disabled=false;
      }
    };
    document.body.append(overlay);next.focus?.();return true;
  }
  function back(){if(g('password-recovery')){g('password-recovery').querySelector('[data-cancel]').click();return true;}if(closeEmailAccess){g('native-email-access')?.querySelector('[data-cancel]')?.click();return true;}if(g('transparent-checkout')){g('transparent-checkout').querySelector('[data-close]')?.click();return true;}if(g('minimum-settings')){g('minimum-settings').querySelector('[data-close]')?.click();return true;}if(g('reminder-prompt')){g('reminder-prompt').remove();return true;}const modal=document.querySelector('.modal-overlay.open');if(modal){modal.classList.remove('open');return true;}if(fichaAssociado&&g('view-associado').classList.contains('active')){if(!g('tab-assoc-inicio').classList.contains('active')){showAssocTab('tab-assoc-inicio');return true;}}if(fichaDoador&&g('view-doador').classList.contains('active')){if(!g('tab-doador-inicio').classList.contains('active')){showDoadorTab('tab-doador-inicio');return true;}}return false;}
  function init(){
    for(const id of ['view-admin-login','view-associado','view-doador','view-admin']){
      const links=document.createElement('nav');links.className='privacy-links';links.setAttribute('aria-label','Privacidade e conta');
      for(const [file,label] of [['privacidade.html','Privacidade'],['excluir-conta.html','Solicitar exclusão da conta']]){
        const link=document.createElement('a');link.href='https://www.ongporamor.top/'+file;link.textContent=label;
        link.onclick=event=>{if(window.AmorAndroid){event.preventDefault();AmorAndroid.openExternal(link.href);}};links.append(link);
      }
      (id==='view-admin-login'?g(id).querySelector('.login-card')||g(id):g(id)).append(links);
    }
    window.AmorSponsors?.install({gateway,session:()=>checked(sb.auth.getSession()),logout,isAdmin:()=>admin,showView,toast,hasAssociate:async()=>Boolean(await myAssociate(await user())),openAssociate:openAssociateArea});
    g('inp-valor').setAttribute('aria-describedby','minimum-contribution-hint');
    g('inp-valor').addEventListener('input',()=>{g('inp-valor').dataset.userEdited='true';});
    g('inp-valor').addEventListener('focus',()=>loadContributionSettings().catch(()=>{}));
    g('df-valor').addEventListener('input',()=>{g('df-valor').dataset.userEdited='true';});
    g('df-valor').addEventListener('focus',()=>loadContributionSettings().catch(()=>{}));
    loadContributionSettings().catch(()=>{if(!contributionSettingsReady)for(const label of document.querySelectorAll('[data-minimum-associado]'))label.textContent='Indisponível';});
    const banner=document.createElement('div');banner.className='app-network';banner.setAttribute('role','status');banner.id='network-status';document.body.prepend(banner);
    function network(){banner.hidden=navigator.onLine;banner.textContent='Você está sem internet. Os lembretes continuam no Android. Pagamentos e atualizações precisam de conexão.';}
    addEventListener('online',()=>{network();resume().catch(fail);});addEventListener('offline',network);network();
    for(const input of document.querySelectorAll('input,select,textarea')){const label=input.closest('.field')?.querySelector('label');if(label&&input.id)label.setAttribute('for',input.id);}
    for(const b of document.querySelectorAll('.btn-eye')){b.tabIndex=0;b.setAttribute('aria-label','Mostrar ou ocultar senha');}
    for(const id of ['inp-cpf','inp-cep','inp-nasc','edit-cpf']){const input=g(id);if(input)input.inputMode='numeric';}
    for(const id of ['inp-tel','df-tel','edit-tel']){const input=g(id);if(input){input.type='tel';input.inputMode='tel';}}
    for(const id of ['inp-valor','df-valor','edit-valor']){const input=g(id);if(input)input.inputMode='decimal';}
    for(const wrapper of document.querySelectorAll('.table-scroll')){wrapper.tabIndex=0;wrapper.setAttribute('role','region');wrapper.setAttribute('aria-label','Tabela com rolagem horizontal');}
    for(const button of document.querySelectorAll('.modal-close'))button.setAttribute('aria-label','Fechar janela');
    for(const button of document.querySelectorAll('.bnav-item')){const label=button.querySelector('span')?.textContent.trim();if(label){button.setAttribute('aria-label',label);button.title=label;}button.querySelector('i')?.setAttribute('aria-hidden','true');}
    const toastEl=g('toast');if(toastEl){toastEl.setAttribute('role','status');toastEl.setAttribute('aria-live','polite');}
    g('adm-login').type='email';g('adm-login').placeholder='E-mail da gestão';g('adm-login').autocomplete='username';g('adm-senha').autocomplete='current-password';
    g('cad-senha').placeholder='Mínimo 10 caracteres';
    g('inp-cidade').readOnly=false;g('inp-email').readOnly=true;if(g('df-email'))g('df-email').readOnly=true;
    const adminLink=document.createElement('button');adminLink.className='recovery-button';adminLink.textContent='Receber link de acesso por e-mail';adminLink.onclick=()=>busy('admin-link',async()=>{const email=g('adm-login').value.trim().toLowerCase();if(!email||!g('adm-login').checkValidity())return toast('Preencha o e-mail da gestão.','err');await checked(sb.auth.signInWithOtp({email,options:{emailRedirectTo:'https://www.ongporamor.top/'}}));toast('Confira seu e-mail para concluir o acesso.');});g('tab-admin').append(adminLink);
    document.querySelector('.login-card-top-sub').textContent='Seu apoio transforma vidas. Entre para acompanhar.';
    const recovery=document.createElement('button');recovery.className='recovery-button';recovery.textContent='Esqueci minha senha';recovery.onclick=recover;g('btn-assoc-login').after(recovery);
    const activate=document.createElement('p');activate.className='login-hint';activate.textContent='Já contribuía antes? Ative seu acesso em Criar Conta com o mesmo e-mail. Confirme o e-mail para reencontrar seu histórico.';g('tab-login').append(activate);
    const restore=document.createElement('section');restore.className='session-restore assoc-section';restore.id='session-restore';restore.hidden=true;
    restore.innerHTML='<div class="assoc-section-body"><p role="status"></p><div class="session-restore-actions" hidden><button class="btn-next" type="button" data-retry>Tentar novamente</button><button class="recovery-button" type="button" data-exit>Sair da conta</button></div></div>';
    restore.querySelector('[data-retry]').onclick=checkAdminMode;restore.querySelector('[data-exit]').onclick=logout;
    g('view-admin-login').querySelector('.login-card').after(restore);
    if(window.AmorAndroid){
      for(const id of ['view-associado','view-doador']){
        const card=document.createElement('section');card.className='reminder-control';card.dataset.reminderControl='true';
        card.innerHTML='<strong>Notificações</strong><p role="status"></p><button type="button" data-enable>Ativar notificações</button><button type="button" data-disable>Desativar notificações</button>';
        card.querySelector('[data-enable]').onclick=activateReminders;
        card.querySelector('[data-disable]').onclick=()=>{AmorAndroid.disableNotifications();notificationStateChanged();};
        g(id).querySelector('.privacy-links').before(card);
      }
      notificationStateChanged();
    }
    const composer=document.createElement('section');composer.className='reminder-control push-composer';composer.id='push-composer';
    composer.innerHTML='<h3>Avisos aos usuários</h3><p>Escolha um modelo e envie para os celulares de uma conta que ativou as notificações. Os lembretes automáticos continuam uma vez ao dia, perto das 9h de Brasília. O agradecimento por pagamento é enviado após a confirmação.</p><button type="button" data-load-models>Preparar aviso</button><div data-compose hidden><label for="push-recipient">E-mail do usuário</label><input id="push-recipient" class="fi" type="email" autocomplete="off"><label for="push-template">Tipo de aviso</label><select id="push-template" class="fi"></select><div class="push-message-preview" aria-label="Prévia da notificação"><small>ONG POR AMOR</small><strong data-title></strong><p data-body></p></div><p data-rule></p><div class="push-composer-actions"><button type="button" data-preview>Conferir destinatário</button><button type="button" data-send disabled>Enviar para o celular</button></div></div><p role="status" aria-live="polite"></p>';
    const compose=composer.querySelector('[data-compose]'),recipient=composer.querySelector('input'),select=composer.querySelector('select'),preview=composer.querySelector('[data-preview]'),sendButton=composer.querySelector('[data-send]'),loadModels=composer.querySelector('[data-load-models]'),composerStatus=composer.querySelector('[role=status]');let models=[],prepared=null,working=false;
    function updateTemplate(){
      prepared=null;sendButton.disabled=true;composerStatus.textContent='';const item=models.find(t=>t.id===select.value);if(!item)return;
      composer.querySelector('[data-title]').textContent=item.title;composer.querySelector('[data-body]').textContent=item.body;
      preview.disabled=item.mode==='automatic';composer.querySelector('[data-rule]').textContent=item.mode==='automatic'?'Automático: enviado apenas após um recebimento confirmado, junto ao processamento do comprovante por e-mail. Requer APK 1.4.4 ou superior.':item.mode==='reminder'?'A situação do extrato será conferida antes do envio. Compartilha o limite de um lembrete por dia com o aviso automático.':'Requer APK 1.4.4 ou superior. Até um aviso de gestão por dia para cada celular, além do lembrete de contribuição.';
    }
    function lockComposer(lock){working=lock;recipient.disabled=lock;select.disabled=lock;preview.disabled=lock||models.find(t=>t.id===select.value)?.mode==='automatic';sendButton.disabled=lock||!prepared;}
    select.onchange=updateTemplate;recipient.oninput=()=>{if(!working){prepared=null;sendButton.disabled=true;composerStatus.textContent='Confira o destinatário para preparar o envio.';}};
    loadModels.onclick=()=>busy('push-load-models',async()=>{if(!admin)return;loadModels.disabled=true;composerStatus.textContent='Carregando modelos…';try{const result=await gateway('/push/admin/modelos',{});models=result.templates;select.textContent='';for(const item of models){const option=document.createElement('option');option.value=item.id;option.textContent=item.label+(item.mode==='automatic'?' · automático':'');select.append(option);}select.value=models[0].id;compose.hidden=false;loadModels.hidden=true;updateTemplate();}catch(error){composerStatus.textContent=error.message||'Não foi possível carregar os modelos.';}finally{loadModels.disabled=false;}});
    preview.onclick=()=>busy('push-preview',async()=>{if(!admin||working)return;const email=recipient.value.trim().toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return composerStatus.textContent='Informe um e-mail válido.';prepared=null;lockComposer(true);composerStatus.textContent='Conferindo o cadastro e os celulares…';try{const result=await gateway('/push/admin/prever',{email,template:select.value});prepared={email,template:result.template.id,request_id:crypto.randomUUID()};composerStatus.textContent='Pronto para enviar a '+result.devices+' aparelho(s) de '+email+'.'+(result.requires_update?' Outros '+result.requires_update+' aparelho(s) precisam atualizar o APK.':'')+' Confira a prévia e toque em Enviar para o celular.';}catch(error){composerStatus.textContent=error.message||'Não foi possível conferir o destinatário.';}finally{lockComposer(false);}});
    sendButton.onclick=()=>busy('push-managed-send',async()=>{if(!admin||working||!prepared)return;lockComposer(true);composerStatus.textContent='Enviando o aviso…';try{const result=await gateway('/push/admin/enviar',prepared);composerStatus.textContent=result.accepted>0?'Aviso aceito pelo serviço para '+result.accepted+' aparelho(s). O recebimento depende da conexão e das notificações ativadas.':result.skipped>0?'O limite de avisos de hoje já foi utilizado ou o aparelho foi desvinculado. Nenhum novo envio foi feito.':'Nenhum envio foi aceito. Confira se o usuário precisa atualizar o APK ou reativar as notificações.';if(result.failed||result.expired)composerStatus.textContent+=' Não foi possível encaminhar para '+(Number(result.failed||0)+Number(result.expired||0))+' aparelho(s).';prepared=null;}catch(error){composerStatus.textContent=error.message||'Não foi possível confirmar o envio. Confira antes de tentar novamente.';}finally{lockComposer(false);}});g('tab-financeiro')?.append(composer);
    const pushAdmin=document.createElement('section');pushAdmin.className='reminder-control';pushAdmin.innerHTML='<h3>Teste de notificação</h3><p>Envie um teste aos aparelhos que ativaram notificações nesta conta. O aceite do provedor não confirma a exibição no celular.</p><label for="push-admin-email">E-mail da conta</label><input id="push-admin-email" class="fi" type="email" autocomplete="off"><button type="button">Enviar notificação de teste</button><p role="status" aria-live="polite"></p>';
    pushAdmin.querySelector('button').onclick=()=>busy('push-admin-send',async()=>{if(!admin)return;const input=pushAdmin.querySelector('input'),status=pushAdmin.querySelector('[role=status]');if(!input.value.trim()||!input.checkValidity())return status.textContent='Informe um e-mail válido.';const b=pushAdmin.querySelector('button');b.disabled=true;try{const r=await gateway('/push/admin/testar',{email:input.value.trim()});status.textContent=r.accepted>0?'Teste aceito pelo serviço de entrega para '+r.accepted+' aparelho(s). Confira o recebimento no celular.':'Nenhum envio foi aceito. Confira o registro e a conexão dos aparelhos.';}catch(e){status.textContent=e.message||'Não foi possível enviar o teste.';}finally{b.disabled=false;}});g('tab-financeiro')?.append(pushAdmin);
    document.addEventListener('visibilitychange',()=>{if(document.hidden)pararPolling();else resume().catch(fail);});
    sb.auth.onAuthStateChange((event)=>{if(event==='PASSWORD_RECOVERY')showRecovery();if(event==='SIGNED_OUT'&&currentUser)resetSessionView();if(event==='TOKEN_REFRESHED')setTimeout(syncNative,0);});
    startup=checkAdminMode();
  }
  async function resume(){
    if(emailAccessActive)return;
    if(!currentUser&&!g('session-restore').hidden)await checkAdminMode();
    await refresh();iniciarPolling();
  }
  const api={doAssocLogin,doCadastro,doLogin,doLogout:logout,doAssocLogout:logout,doDoadorLogout:logout,checkAdminMode,carregarDadosAssociado,carregarDadosDoador,_buscarTodosPagamentosAssociado,_buscarPagamentosDoador,_garantirPagamentosPendentes:ensure,_garantirPagamentosDoadorPendentes:ensure,submitForm,submitDonorForm,loadAssociados,loadDoadores,saveEdit,iniciarPolling,pararPolling,loadMPFinanceiro,
    renderPagamentosAssociado:()=>renderPayments('associado'),renderPagamentosDoador:()=>renderPayments('doador'),renderTable:()=>renderPeople('associado'),renderDoadores:()=>renderPeople('doador'),updateKPIs,renderPendencias,printAssociado:printProfile,printFichaEmBranco:printBlank,printTable:printCurrent,
    togglePay:(id,m)=>toggle('associado',id,m),togglePayDoador:(id,m)=>toggle('doador',id,m),doDelete:()=>archive('associado',deleteId),doDeleteDoador:()=>archive('doador',deleteDoadorId),
    openCobranca:id=>cobrar('associado',id),openCobrancaDoador:id=>cobrar('doador',id),
    pagarViaMPAssociado:m=>pay('associado',fichaAssociado?.id,[m]),pagarViaMPDoador:m=>pay('doador',fichaDoador?.id,[m]),
    pagarAdiantamentoMP:()=>pay(adiantamentoContext==='doador'?'doador':'associado',adiantamentoContext==='doador'?fichaDoador?.id:fichaAssociado?.id,[...adiantamentoSelecionados]),
    pagarAssinaturaMP:()=>toast('Use o pagamento por contribuição. A cobrança automática será disponibilizada após a validação da integração.'),
    criarPagamentoMP:()=>toast('Abra seu extrato para escolher a contribuição.'),checkDoadorLogin:async()=>false,
    sincronizarPagamentosAssociado:sincronizar,sincronizarPagamentosDoador:sincronizar,forceSincronizacaoTotal:sincronizar,
    sincronizarPagamentosMP:async()=>{},sincronizarMPBackground:async()=>{},refresh,syncNative,openPayments,openAssociateArea,openEmailAccess,maybeOfferReminders,notificationStateChanged,minimumContribution:()=>contributionSettings.minimum_associado,loadContributionSettings,openMinimumSettings,back,init};
  return api;
})();
window.AmorApp=AmorApp;
window.amorOpenPayments=AmorApp.openPayments;
window.amorOpenEmailAccess=AmorApp.openEmailAccess;
window.amorNotificationStateChanged=AmorApp.notificationStateChanged;
AmorApp.init();
