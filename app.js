'use strict';

const BASE_URL = 'https://dalel-manhin.com';
const STORAGE_KEY = 'dalel-organisations-json';
const CUSTOM_FIELD_STORAGE_KEY = 'dalel-custom-fields';
const BASE_COLUMNS = ['company_name','logo','city','address','phone','fax','email','website','profile_url'];
let customFields = loadCustomFields();
let COLUMNS = [...BASE_COLUMNS, ...customFields.map(field => field.key)];
const FIELD_LABELS = {company_name:'Organisation Name',logo:'Logo',city:'City',address:'Address',phone:'Phone Number',fax:'Fax Number',email:'Email Address',website:'Website',profile_url:'Details Page URL'};
customFields.forEach(field => { FIELD_LABELS[field.key] = field.label; });
let rows = loadRows();
let tableFields = [...COLUMNS];
let currentAccount = null;

const byId = id => document.getElementById(id);
const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
const EMAIL_PATTERN = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;

function decodeCloudflareEmail(encoded){
  const hex = clean(encoded);
  if(!/^[0-9a-f]+$/i.test(hex) || hex.length < 4 || hex.length % 2) return '';
  const key = parseInt(hex.slice(0, 2), 16);
  let email = '';
  for(let index = 2; index < hex.length; index += 2){
    email += String.fromCharCode(parseInt(hex.slice(index, index + 2), 16) ^ key);
  }
  return EMAIL_PATTERN.test(email) ? email : '';
}

function validEmail(value){
  const email = clean(value).replace(/^mailto:/i, '').split('?')[0];
  return EMAIL_PATTERN.test(email) && !/^email@protected$/i.test(email) ? email : '';
}

function extractEmail(document, text){
  const protectedEmail = document.querySelector('[data-cfemail]');
  const decoded = decodeCloudflareEmail(protectedEmail?.getAttribute('data-cfemail'));
  if(decoded) return decoded;

  const emailElement = document.querySelector('[data-email],[data-mail],a[href^="mailto:"]');
  const candidates = [
    emailElement?.getAttribute('data-email'),
    emailElement?.getAttribute('data-mail'),
    emailElement?.getAttribute('href'),
    valueByLabel(document, ['\u0628\u0631\u064a\u062f \u0627\u0644\u0645\u0624\u0633\u0633\u0629','\u0627\u0644\u0628\u0631\u064a\u062f \u0627\u0644\u0625\u0644\u0643\u062a\u0631\u0648\u0646\u064a','Email','E-mail']),
    text.match(/[A-Z0-9._%+-]+\s*(?:@|\[at\]|\(at\))\s*[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0]
  ];
  for(const candidate of candidates){
    const normalized = clean(candidate).replace(/\s*(?:\[at\]|\(at\))\s*/i, '@');
    const email = validEmail(normalized);
    if(email) return email;
  }
  return '';
}

function log(message){
  const output = byId('log');
  output.textContent += message + '\n';
  output.scrollTop = output.scrollHeight;
}

function absoluteUrl(value){
  if(!value) return '';
  try { return new URL(value, BASE_URL).href; }
  catch { return ''; }
}

function parseHtml(html){
  return new DOMParser().parseFromString(html, 'text/html');
}

function unwrapSavedSource(html){
  const wrapper = parseHtml(html);
  const lines = [...wrapper.querySelectorAll('.line-content')];
  const source = lines.length ? lines.map(line => line.textContent).join('\n') : html;

  if(!/[ØÙ]/.test(source)) return source;
  try {
    const bytes = Uint8Array.from(source, character => character.charCodeAt(0));
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return source;
  }
}

function valueAfterHeading(document, labels){
  const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')];
  const heading = headings.find(item => labels.some(label => clean(item.textContent).includes(label)));
  return clean(heading?.nextElementSibling?.textContent);
}

function valueByLabel(document, labels){
  const candidates = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6,dt,th,label,strong,b,p,span,div')];
  const label = candidates.find(item => {
    const value = clean(item.textContent).replace(/[:：]\s*$/, '');
    return labels.some(expected => value === expected || value.startsWith(`${expected}:`) || value.startsWith(`${expected}：`));
  });
  if(!label) return '';
  const sibling = label.nextElementSibling;
  if(sibling && clean(sibling.textContent)) return clean(sibling.textContent);
  const parentText = clean(label.parentElement?.textContent);
  const labelText = clean(label.textContent);
  return clean(parentText.startsWith(labelText) ? parentText.slice(labelText.length).replace(/^\s*[:：-]\s*/, '') : '');
}

function extractCompanyName(document){
  const headings = [...document.querySelectorAll('h1')];
  const siteHeading = '\u062f\u0644\u064a\u0644 \u0627\u0644\u062c\u0647\u0627\u062a \u0627\u0644\u0645\u0627\u0646\u062d\u0629';
  const specificHeading = document.querySelector('.col-12 > h1.text-center, h1.text-center') || [...headings].reverse().find(heading => {
    const value = clean(heading.textContent);
    return value && value !== siteHeading;
  });
  if(specificHeading) return clean(specificHeading.textContent);

  const socialTitle = document.querySelector('meta[property="og:title"],meta[name="twitter:title"]')?.getAttribute('content');
  return clean(socialTitle).replace(new RegExp(`\\s*-\\s*${siteHeading}\\s*$`), '') || clean(document.title).replace(new RegExp(`\\s*-\\s*${siteHeading}\\s*$`), '');
}

function validCompanyName(value){
  const name = clean(value);
  const invalidNames = [
    '\u062f\u0644\u064a\u0644 \u0627\u0644\u062c\u0647\u0627\u062a \u0627\u0644\u0645\u0627\u0646\u062d\u0629',
    '\u0639\u0631\u0636 \u0627\u0644\u0645\u0632\u064a\u062f',
    '\u0639\u0631\u0636 \u0627\u0644\u0645\u0632\u064a\u062f..'
  ];
  return name.length > 2 && !invalidNames.includes(name) ? name : '';
}

function extractDetail(document, profileUrl){
  const text = clean(document.body?.innerText);
  const externalLink = [...document.querySelectorAll('a[href^="http"]')].find(link => {
    try { return !new URL(link.href).hostname.endsWith('dalel-manhin.com'); }
    catch { return false; }
  });
  const name = extractCompanyName(document);
  const image = [...document.querySelectorAll('img[src]')].find(item =>
    clean(item.alt).includes(name) || clean(item.title).includes(name)
  );

  const detail = {
    company_name: name,
    logo: absoluteUrl(image?.getAttribute('src')),
    city: clean(document.querySelector('a[href*="city"],a[href*="cities"]')?.textContent),
    address: valueAfterHeading(document, ['العنوان']),
    phone: valueAfterHeading(document, ['الهاتف','الجوال']) || clean(text.match(/\+?\d[\d\s/()\-]{6,}\d/)?.[0]),
    fax: valueAfterHeading(document, ['رقم الفاكس','الفاكس']),
    email: extractEmail(document, text),
    website: externalLink?.href || '',
    profile_url: profileUrl,
  };
  customFields.forEach(field => { detail[field.key] = valueByLabel(document, [field.label]); });
  return detail;
}

function extractList(document){
  return [...document.querySelectorAll('a[href]')]
    .filter(link => /\/organisations\/[^/]+\/details/.test(link.getAttribute('href') || ''))
    .map(link => {
      const card = link.closest('.strip_list,article,.box_list,.card,li') || link.closest('.row') || link.parentElement;
      const nameLink = card?.querySelector('h1 a[href*="/organisations/"][href*="/details"],h2 a[href*="/organisations/"][href*="/details"],h3 a[href*="/organisations/"][href*="/details"],h4 a[href*="/organisations/"][href*="/details"]');
      const heading = card?.querySelector('h1,h2,h3,h4,h5,h6');
      const image = card?.querySelector('img[src]');
      return {
        company_name: validCompanyName(nameLink?.textContent) || validCompanyName(image?.getAttribute('alt')) || validCompanyName(heading?.textContent) || validCompanyName(link.textContent),
        logo: absoluteUrl(image?.getAttribute('src')),
        city:'', address:'', phone:'', fax:'', email:'', website:'',
        profile_url: absoluteUrl(link.getAttribute('href')),
      };
    })
    .filter(row => row.profile_url);
}

function parseFile(html){
  const source = unwrapSavedSource(html);
  const document = parseHtml(source);
  const listRows = extractList(document);
  if(listRows.length) return listRows;

  const profileUrl = source.match(/https:\/\/dalel-manhin\.com\/organisations\/[^/\s"']+\/details/)?.[0] || '';
  const detail = extractDetail(document, profileUrl);
  return detail.company_name ? [detail] : [];
}

function loadRows(){
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(stored) ? stored : [];
  } catch {
    localStorage.removeItem(STORAGE_KEY);
    return [];
  }
}

function loadCustomFields(){
  try {
    const stored = JSON.parse(localStorage.getItem(CUSTOM_FIELD_STORAGE_KEY) || '[]');
    return Array.isArray(stored) ? stored.filter(field => field && field.key && field.label) : [];
  } catch { return []; }
}

function customFieldKey(label){
  const slug = String(label).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '');
  const base = `custom_${slug || 'field'}`;
  let key = base;
  let suffix = 2;
  while(COLUMNS.includes(key)){ key = `${base}_${suffix++}`; }
  return key;
}

function addCustomField(labelOverride = ''){
  const input = byId('customFieldInput');
  const label = clean(typeof labelOverride === 'string' ? labelOverride : input.value);
  if(!label){ log('Enter a details-page label before adding a custom field.'); return; }
  const existing = customFields.find(field => field.label.toLowerCase() === label.toLowerCase());
  if(existing){
    input.value = '';
    renderFieldPicker();
    render();
    log(`The custom field "${label}" is already available.`);
    return;
  }

  const field = {key:customFieldKey(label), label};
  customFields.push(field);
  COLUMNS.push(field.key);
  tableFields = [...COLUMNS];
  FIELD_LABELS[field.key] = field.label;
  localStorage.setItem(CUSTOM_FIELD_STORAGE_KEY, JSON.stringify(customFields));
  input.value = '';
  renderFieldPicker();
  render();
  log(`Custom field "${label}" added. It will be collected automatically from details pages.`);
}

function removeCustomField(key){
  const field = customFields.find(item => item.key === key);
  if(!field) return;
  customFields = customFields.filter(item => item.key !== key);
  COLUMNS = COLUMNS.filter(column => column !== key);
  tableFields = [...COLUMNS];
  rows.forEach(row => { delete row[key]; });
  delete FIELD_LABELS[key];
  localStorage.setItem(CUSTOM_FIELD_STORAGE_KEY, JSON.stringify(customFields));
  saveRows();
  renderFieldPicker();
  render();
  log(`Custom field "${field.label}" removed.`);
}

function renderFieldPicker(){
  byId('fieldPicker').innerHTML = customFields.length
    ? customFields.map(field => `<div class="field-option"><span>${escapeHtml(field.label)}</span><button type="button" class="remove-field" data-field="${escapeHtml(field.key)}" title="Remove custom field">Remove</button></div>`).join('')
    : '<span class="muted">No custom fields added.</span>';
}

function saveRows(){
  localStorage.setItem(STORAGE_KEY, JSON.stringify(rows));
}

function mergeRows(importedRows){
  const merged = new Map(rows.map(row => [row.profile_url || row.company_name, row]));
  importedRows.forEach(row => {
    const key = row.profile_url || row.company_name;
    if(!key) return;
    const previous = merged.get(key) || {};
    const combined = {...previous};
    COLUMNS.forEach(column => {
      if(column === 'email'){
        if(validEmail(row.email)) combined.email = validEmail(row.email);
        else if(!validEmail(combined.email)) combined.email = '';
      } else if(row[column]) combined[column] = row[column];
    });
    merged.set(key, combined);
  });
  rows = [...merged.values()];
  saveRows();
  render();
}

function escapeHtml(value){
  return String(value || '').replace(/[&<>"']/g, character => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[character]);
}

function render(){
  byId('count').textContent = `${rows.length} unique organisation${rows.length === 1 ? '' : 's'} stored`;
  const headings = tableFields.map(column => `<th>${escapeHtml(FIELD_LABELS[column])}</th>`).join('');
  const body = rows.map(row => `<tr>${tableFields.map(column => `<td>${escapeHtml(row[column])}</td>`).join('')}</tr>`).join('');
  byId('table').innerHTML = `<thead><tr>${headings}</tr></thead><tbody>${body}</tbody>`;
  updateDashboardStats();
}

function updateDashboardStats(){
  byId('statsOrganizations').textContent = rows.length;
  byId('statsCustomFields').textContent = customFields.length;
  byId('statsAccount').textContent = currentAccount ? 'Signed In' : 'Guest';
}

function initials(name){
  return clean(name).split(' ').filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || 'G';
}

function updateProfile(user = null){
  currentAccount = user;
  const name = user?.name || 'Guest User';
  const email = user?.email || 'Local workspace';
  const avatar = initials(name);
  byId('sidebarAvatar').textContent = avatar;
  byId('sidebarUserName').textContent = name;
  byId('sidebarUserEmail').textContent = email;
  byId('profileAvatar').textContent = avatar;
  byId('profileName').textContent = name;
  byId('profileFullName').textContent = name;
  byId('profileEmail').textContent = user?.email || 'Not available in guest mode';
  byId('profileRole').textContent = user ? 'Registered workspace member' : 'Guest workspace';
  byId('profileAccountType').textContent = user ? 'Registered account' : 'Guest';
  byId('profileLoginBtn').classList.toggle('hidden', !!user);
  updateDashboardStats();
}

function navigateDashboard(view){
  const titles = {overview:'Dashboard Overview',data:'Data Workspace',ai:'AI Data Assistant',profile:'User Profile'};
  document.querySelectorAll('[data-view-panel]').forEach(panel => panel.classList.toggle('active', panel.dataset.viewPanel === view));
  document.querySelectorAll('.nav-button[data-view]').forEach(button => button.classList.toggle('active', button.dataset.view === view));
  byId('pageTitle').textContent = titles[view] || 'Dashboard';
  byId('sidebar').classList.remove('open');
  byId('sidebarOverlay').classList.remove('open');
  window.scrollTo({top:0,behavior:'smooth'});
}

function detailApiUrl(profileUrl){
  const apiBase = location.protocol === 'file:' ? 'http://localhost:3000' : '';
  return `${apiBase}/api/detail-html?url=${encodeURIComponent(profileUrl)}`;
}

async function collectDetails(listRows){
  let completed = 0;
  const detailFields = tableFields.filter(field => !['company_name','logo','profile_url'].includes(field));
  const collectCompanyName = tableFields.includes('company_name');
  if(!detailFields.length && !collectCompanyName) return completed;
  for(const row of listRows){
    const hasRequestedDetails = detailFields.every(field => field === 'email' ? validEmail(row[field]) : clean(row[field]));
    const hasCompanyName = !collectCompanyName || validCompanyName(row.company_name);
    if(!row.profile_url || (hasRequestedDetails && hasCompanyName)) continue;
    log(`Collecting details (${completed + 1} of ${listRows.length}): ${row.company_name}`);
    try {
      const response = await fetch(detailApiUrl(row.profile_url), {cache:'no-store'});
      if(!response.ok) throw new Error(`HTTP ${response.status}`);
      const detail = extractDetail(parseHtml(await response.text()), row.profile_url);
      mergeRows([{...row, ...detail, company_name: validCompanyName(detail.company_name) || validCompanyName(row.company_name)}]);
      completed += 1;
    } catch(error){
      log(`Unable to collect details: ${error.message}. Confirm that the local service is running and open http://localhost:3000.`);
    }
  }
  return completed;
}

async function importFiles(){
  const files = [...byId('htmlFiles').files];
  if(!files.length){ log('Select at least one HTML file to begin the import.'); return; }

  let imported = 0;
  for(const file of files){
    try {
      const fileRows = parseFile(await file.text());
      mergeRows(fileRows);
      imported += fileRows.length;
      log(`Imported ${fileRows.length} organisation${fileRows.length === 1 ? '' : 's'} from ${file.name}.`);
      const detailed = await collectDetails(fileRows);
      if(detailed) log(`Successfully collected details for ${detailed} organisation${detailed === 1 ? '' : 's'}.`);
    } catch(error){
      log(`Unable to import ${file.name}: ${error.message}`);
    }
  }
  log(`Import complete. ${imported} record${imported === 1 ? '' : 's'} processed; ${rows.length} unique organisation${rows.length === 1 ? '' : 's'} stored.`);
}

async function collectStoredDetails(){
  if(!rows.length){ log('Import organisation records before collecting details.'); return; }
  log(`Collecting all configured fields for ${rows.length} stored organisation${rows.length === 1 ? '' : 's'}...`);
  const completed = await collectDetails([...rows]);
  log(completed
    ? `Collection complete. ${completed} organisation${completed === 1 ? '' : 's'} updated.`
    : 'No records were updated. The configured fields may already be available; review the log for any request errors.');
}

function csvContent(){
  const quote = value => `"${String(value || '').replace(/"/g, '""')}"`;
  return '\ufeff' + [tableFields.join(','), ...rows.map(row => tableFields.map(column => quote(row[column])).join(','))].join('\r\n');
}

function exportRows(){
  return rows.map(row => Object.fromEntries(tableFields.map(field => [field, row[field] || ''])));
}

function download(filename, content, type){
  if(!rows.length){ log('There is no stored data available to export.'); return; }
  const url = URL.createObjectURL(new Blob([content], {type}));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

byId('importBtn').onclick = importFiles;
byId('collectBtn').onclick = collectStoredDetails;
byId('addFieldBtn').onclick = addCustomField;
byId('customFieldInput').onkeydown = event => { if(event.key === 'Enter'){ event.preventDefault(); addCustomField(); } };
byId('fieldPicker').onclick = event => {
  const button = event.target.closest('.remove-field');
  if(button) removeCustomField(button.dataset.field);
};
byId('jsonBtn').onclick = () => download('dalel-organisations.json', JSON.stringify(exportRows(), null, 2), 'application/json;charset=utf-8');
byId('csvBtn').onclick = () => download('dalel-organisations.csv', csvContent(), 'text/csv;charset=utf-8');
byId('clearBtn').onclick = () => {
  rows = [];
  localStorage.removeItem(STORAGE_KEY);
  render();
  log('All stored organisation data has been cleared.');
};

renderFieldPicker();
render();

let authMode = 'login';
let chatHistory = [];

async function apiRequest(url, options = {}){
  const response = await fetch(url, {
    ...options,
    headers:{'Content-Type':'application/json',...(options.headers || {})}
  });
  const payload = await response.json().catch(() => ({}));
  if(!response.ok) throw new Error(payload.error || `Request failed with status ${response.status}.`);
  return payload;
}

function showAuthenticatedUser(user){
  updateProfile(user);
  byId('userName').textContent = user.name;
  byId('authGate').classList.add('hidden');
  byId('appShell').classList.remove('hidden');
  byId('loginBtn').classList.add('hidden');
  byId('logoutBtn').classList.remove('hidden');
  byId('aiSettings').classList.remove('hidden');
  loadAiSettings();
}

function showGuest(){
  updateProfile(null);
  byId('userName').textContent = 'Guest Mode';
  byId('authGate').classList.add('hidden');
  byId('appShell').classList.remove('hidden');
  byId('loginBtn').classList.remove('hidden');
  byId('logoutBtn').classList.add('hidden');
  byId('aiSettings').classList.add('hidden');
  byId('aiSettingsStatus').textContent = 'Sign in to configure your personal OpenAI API key and use AI chat.';
  byId('profileAiStatus').textContent = 'Sign in to configure a personal API key';
}

function showAuthMode(mode){
  authMode = mode;
  const registering = mode === 'register';
  byId('loginTab').classList.toggle('active', !registering);
  byId('registerTab').classList.toggle('active', registering);
  byId('authName').classList.toggle('hidden', !registering);
  byId('authName').required = registering;
  byId('authPassword').autocomplete = registering ? 'new-password' : 'current-password';
  byId('authSubmit').textContent = registering ? 'Create Account' : 'Sign In';
  byId('authError').textContent = '';
}

async function checkAuthentication(){
  try {
    const payload = await apiRequest('/api/auth/me');
    payload.user ? showAuthenticatedUser(payload.user) : showGuest();
  } catch { showGuest(); }
}

async function submitAuthentication(event){
  event.preventDefault();
  const button = byId('authSubmit');
  const error = byId('authError');
  button.disabled = true;
  error.textContent = '';
  try {
    const payload = await apiRequest(`/api/auth/${authMode}`, {
      method:'POST',
      body:JSON.stringify({name:byId('authName').value,email:byId('authEmail').value,password:byId('authPassword').value})
    });
    byId('authForm').reset();
    showAuthenticatedUser(payload.user);
  } catch(requestError){ error.textContent = requestError.message; }
  finally { button.disabled = false; }
}

async function loadAiSettings(){
  const status = byId('aiSettingsStatus');
  try {
    const setting = await apiRequest('/api/ai/settings');
    byId('aiModel').value = setting.model;
    status.textContent = setting.configured
      ? `A personal API key is configured. Model: ${setting.model}.`
      : setting.appSecretConfigured ? 'No personal API key configured.' : 'Server APP_SECRET is missing. Configure it before saving an API key.';
    byId('profileAiStatus').textContent = setting.configured ? `Configured with ${setting.model}` : 'No personal API key configured';
  } catch(error){ status.textContent = error.message; }
}

async function saveAiSettings(event){
  event.preventDefault();
  const status = byId('aiSettingsStatus');
  try {
    const result = await apiRequest('/api/ai/settings', {method:'PUT',body:JSON.stringify({apiKey:byId('aiApiKey').value,model:byId('aiModel').value})});
    byId('aiApiKey').value = '';
    status.textContent = `Personal AI settings saved securely. Model: ${result.model}.`;
    byId('profileAiStatus').textContent = `Configured with ${result.model}`;
  } catch(error){ status.textContent = error.message; }
}

async function deleteAiSettings(){
  const status = byId('aiSettingsStatus');
  try {
    await apiRequest('/api/ai/settings', {method:'DELETE',body:'{}'});
    byId('aiApiKey').value = '';
    status.textContent = 'Your personal API key has been removed.';
    byId('profileAiStatus').textContent = 'No personal API key configured';
  } catch(error){ status.textContent = error.message; }
}

function addChatMessage(role, content){
  const message = document.createElement('div');
  message.className = `chat-message ${role}`;
  message.textContent = content;
  byId('chatMessages').appendChild(message);
  byId('chatMessages').scrollTop = byId('chatMessages').scrollHeight;
}

function applyAiActions(actions){
  let changes = 0;
  for(const action of actions){
    if(action?.type === 'add_field' && clean(action.label)){
      const before = customFields.length;
      addCustomField(clean(action.label));
      if(customFields.length > before) changes += 1;
      continue;
    }
    if(action?.type === 'delete_field'){
      const field = customFields.find(item => item.key === action.field || item.label === action.field);
      if(field){ removeCustomField(field.key); changes += 1; }
      continue;
    }
    if(action?.type === 'update_row' && action.updates && typeof action.updates === 'object'){
      const row = rows.find(item => (action.profile_url && item.profile_url === action.profile_url) || (action.company_name && clean(item.company_name) === clean(action.company_name)));
      if(!row) continue;
      for(const [field, value] of Object.entries(action.updates)){
        if(COLUMNS.includes(field) && typeof value !== 'object'){
          row[field] = clean(value);
          changes += 1;
        }
      }
    }
  }
  if(changes){ saveRows(); render(); }
  return changes;
}

async function submitChat(event){
  event.preventDefault();
  const input = byId('chatInput');
  const message = clean(input.value);
  if(!message) return;
  input.value = '';
  addChatMessage('user', message);
  chatHistory.push({role:'user',content:message});
  const button = byId('chatSend');
  button.disabled = true;
  try {
    const payload = await apiRequest('/api/ai/chat', {
      method:'POST',
      body:JSON.stringify({
        messages:chatHistory.slice(-12),
        fields:tableFields.map(key => ({key,label:FIELD_LABELS[key],custom:customFields.some(field => field.key === key)})),
        rows:rows.slice(0, 100)
      })
    });
    const changes = applyAiActions(payload.actions || []);
    const reply = `${payload.reply || 'Done.'}${changes ? `\n\nApplied ${changes} table change${changes === 1 ? '' : 's'}.` : ''}`;
    addChatMessage('assistant', reply);
    chatHistory.push({role:'assistant',content:reply});
  } catch(error){ addChatMessage('error', error.message); }
  finally { button.disabled = false; input.focus(); }
}

byId('loginTab').onclick = () => showAuthMode('login');
byId('registerTab').onclick = () => showAuthMode('register');
byId('loginBtn').onclick = () => { showAuthMode('login'); byId('authGate').classList.remove('hidden'); };
byId('guestBtn').onclick = showGuest;
byId('authForm').onsubmit = submitAuthentication;
byId('logoutBtn').onclick = async () => {
  await apiRequest('/api/auth/logout', {method:'POST',body:'{}'}).catch(() => {});
  chatHistory = [];
  showGuest();
};
byId('aiSettings').onsubmit = saveAiSettings;
byId('deleteAiSettings').onclick = deleteAiSettings;
byId('chatForm').onsubmit = submitChat;
document.querySelectorAll('[data-view],[data-go-view]').forEach(button => {
  button.onclick = () => navigateDashboard(button.dataset.view || button.dataset.goView);
});
byId('mobileToggle').onclick = () => { byId('sidebar').classList.toggle('open'); byId('sidebarOverlay').classList.toggle('open'); };
byId('sidebarOverlay').onclick = () => { byId('sidebar').classList.remove('open'); byId('sidebarOverlay').classList.remove('open'); };
byId('profileLoginBtn').onclick = () => { showAuthMode('login'); byId('authGate').classList.remove('hidden'); };
checkAuthentication();
