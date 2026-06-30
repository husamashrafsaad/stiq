/**
 * Autofill bridge between the [[vaultSession]] and the Tor-routed WebView.
 *
 * Two pieces of page-injected JS:
 *  - buildAutofillJs(): fills the username + password fields from a vault entry. It NEVER submits —
 *    the user always clicks login themselves. Values are JSON-embedded so a password containing
 *    quotes/backslashes/script can't break out of the injected snippet.
 *  - CAPTURE_JS: a load-time listener that, when a login form is submitted, posts the entered
 *    credentials back to the app (window.ReactNativeWebView.postMessage) so we can offer to save.
 *
 * The page is untrusted, but autofill only runs after a host match, and the credential is exactly
 * what the user was about to type into that page anyway — so the page learning it is expected, not
 * a leak. Filling the WRONG page is the real risk, and that's prevented by the host-match gate.
 */

const USER_SELECTOR =
  'input[type=email],input[type=tel],input[type=text],' +
  'input[name*=user i],input[name*=email i],input[name*=login i],' +
  'input[id*=user i],input[id*=email i],input[autocomplete=username]';

/** JS that fills the first login form with the given credentials. Returns null for empty creds. */
export function buildAutofillJs(username: string, password: string): string {
  const u = JSON.stringify(username);
  const p = JSON.stringify(password);
  const sel = JSON.stringify(USER_SELECTOR);
  return `(function(){try{
    var pw=document.querySelector('input[type=password]');
    if(!pw)return;
    var scope=pw.form||document;
    var user=scope.querySelector(${sel})||document.querySelector(${sel});
    function setVal(el,val){
      try{
        var d=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value');
        if(d&&d.set){d.set.call(el,val);}else{el.value=val;}
      }catch(e){el.value=val;}
      el.dispatchEvent(new Event('input',{bubbles:true}));
      el.dispatchEvent(new Event('change',{bubbles:true}));
    }
    if(user)setVal(user,${u});
    setVal(pw,${p});
  }catch(e){}})();true;`;
}

/** Load-time listener that reports submitted login credentials back to the app. */
export const CAPTURE_JS = `(function(){try{
  if(window.__stiqCap){return;} window.__stiqCap=1;
  var SEL=${JSON.stringify(USER_SELECTOR)};
  function grab(){
    var pw=document.querySelector('input[type=password]');
    if(!pw||!pw.value){return;}
    var scope=pw.form||document;
    var user=scope.querySelector(SEL)||document.querySelector(SEL);
    var msg={type:'stiq-cred',host:location.hostname,username:user?user.value:'',password:pw.value};
    if(window.ReactNativeWebView){window.ReactNativeWebView.postMessage(JSON.stringify(msg));}
  }
  document.addEventListener('submit',grab,true);
  document.addEventListener('click',function(e){
    var t=e.target;
    if(t&&(t.type==='submit'||/log.?in|sign.?in|continue/i.test((t.textContent||'').slice(0,40)))){setTimeout(grab,0);}
  },true);
}catch(e){}})();true;`;

export interface CapturedCredential {
  host: string;
  username: string;
  password: string;
}

/** Parse a postMessage payload from CAPTURE_JS. Returns null for anything else. */
export function parseCaptureMessage(data: string): CapturedCredential | null {
  try {
    const m = JSON.parse(data) as Record<string, unknown>;
    if (
      m &&
      m.type === 'stiq-cred' &&
      typeof m.host === 'string' &&
      typeof m.password === 'string' &&
      m.password.length > 0
    ) {
      return {
        host: m.host,
        username: typeof m.username === 'string' ? m.username : '',
        password: m.password,
      };
    }
  } catch {
    // not our message
  }
  return null;
}
