(function(){
var css='.cwb{position:fixed;inset:0;z-index:99999;background:rgba(3,8,24,.82);display:flex;align-items:center;justify-content:center;padding:20px}.cwm{width:100%;max-width:360px;background:#0b1636;border:1px solid #223a78;border-radius:20px;padding:26px 22px;text-align:center;color:#eaf0ff;font-family:system-ui,sans-serif}.cwm h3{margin:0 0 10px;font-size:17px;color:#eaf0ff}.cwm .big{font-size:36px;font-weight:800;margin:8px 0}.cwm p{margin:0;color:#9fb0d6;line-height:1.6;white-space:pre-line}.cwm .row{display:flex;gap:10px;margin-top:22px}.cwm button{flex:1;border:0;border-radius:12px;padding:14px;font-weight:800;font-size:15px;background:#2563eb;color:#fff}.cwm button.no{background:#1b2a56}.good{color:#12d18e}.bad{color:#ff5263}';
function open(o){return new Promise(function(done){
 if(!document.getElementById('cwcss')){var st=document.createElement('style');st.id='cwcss';st.textContent=css;document.head.appendChild(st)}
 var b=document.createElement('div');b.className='cwb';var m=document.createElement('div');m.className='cwm';m.setAttribute('role','dialog');b.appendChild(m);
 function add(tag,text,cls){if(!text)return;var e=document.createElement(tag);e.textContent=text;if(cls)e.className=cls;m.appendChild(e)}
 add('h3',o.title);add('div',o.big,'big '+(o.tone||''));add('p',o.text);
 var row=document.createElement('div');row.className='row';m.appendChild(row);
 function btn(t,v,cls){var x=document.createElement('button');x.type='button';x.textContent=t;if(cls)x.className=cls;x.onclick=function(){b.remove();done(v)};row.appendChild(x);return x}
 if(o.cancel)btn('Cancel',false,'no');var ok=btn(o.ok||'OK',true);document.body.appendChild(b);ok.focus()})}
window.cwPop=function(title,big,text,tone){return open({title:title,big:big,text:text,tone:tone})};
window.cwConfirm=function(title,text,ok){return open({title:title,text:text,ok:ok||'Confirm',cancel:true})};
document.addEventListener('error',function(e){var i=e.target;if(!i||i.tagName!=='IMG')return;var box=i.closest('.coin,.asset-id');if(!box)return;
 var s=box.querySelector('.s,small'),sym=((s?s.textContent:box.textContent).trim().split(/\s+/)[0]||'?').replace(/[^A-Za-z0-9]/g,'');
 var n=+(i.dataset.f||0);i.dataset.f=n+1;if(n>1)return;
 i.src=n===0?'https://cdn.jsdelivr.net/npm/cryptocurrency-icons@0.18.1/svg/color/'+sym.toLowerCase()+'.svg':'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="32" fill="#2563eb"/><text x="32" y="43" font-size="30" font-family="sans-serif" font-weight="700" fill="#fff" text-anchor="middle">'+sym.charAt(0)+'</text></svg>');
 setTimeout(function(){i.style.visibility='visible'},0)},true);
})();

document.addEventListener('DOMContentLoaded',function(){
 var path=location.pathname.replace(/\.html$/,'');
 if(['/profile','/activity','/wallet','/deposit','/markets','/order','/withdraw'].indexOf(path)<0)return;
 var st=document.createElement('style');
 st.textContent='body{padding-bottom:84px!important}.cwnav{position:fixed;left:0;right:0;bottom:0;z-index:50;display:flex;background:#0b1636;border-top:1px solid #223a78;padding-bottom:env(safe-area-inset-bottom,0px)}.cwnav a{flex:1;text-align:center;padding:10px 0;color:#8da2c9;text-decoration:none;font:700 12px system-ui,sans-serif}.cwnav a span{display:block;font-size:20px;margin-bottom:3px}.cwnav a.on{color:#4a8dff}';
 document.head.appendChild(st);
 var n=document.createElement('nav');n.className='cwnav';
 [['/trade','▥','Trade'],['/profile','♙','Account'],['/activity','◷','History'],['/deposit','＄','Deposit'],['/wallet','▣','Wallet']].forEach(function(x){
  var a=document.createElement('a'),i=document.createElement('span');a.href=x[0];i.textContent=x[1];a.appendChild(i);a.appendChild(document.createTextNode(x[2]));if(path===x[0])a.className='on';n.appendChild(a)});
 document.body.appendChild(n);
 function label(){document.querySelectorAll('table.table').forEach(function(t){var h=t.querySelectorAll('thead th');t.querySelectorAll('tbody tr').forEach(function(r){if(r.cells.length!==h.length)return;Array.prototype.forEach.call(r.cells,function(c,i){c.setAttribute('data-label',h[i].textContent.trim())})})})}
 label();new MutationObserver(label).observe(document.body,{childList:true,subtree:true});
});

document.addEventListener('DOMContentLoaded',function(){
 if(['/','/trade','/profile','/activity','/wallet','/markets','/withdraw','/deposit'].indexOf(location.pathname.replace(/\.html$/,''))<0)return;
 var a=document.createElement('a');a.href='/chat';a.textContent='💬';a.setAttribute('aria-label','Live chat');
 a.style.cssText='position:fixed;right:14px;bottom:calc(92px + env(safe-area-inset-bottom,0px));z-index:9;width:48px;height:48px;border-radius:50%;background:#2563eb;display:flex;align-items:center;justify-content:center;font-size:22px;text-decoration:none;box-shadow:0 6px 18px #0008';
 document.body.appendChild(a);
});
