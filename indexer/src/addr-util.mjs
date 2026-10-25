// Minimal standard bech32 (HRP-agnostic). For ase1 v3 addresses (HRP="ase").
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function polymod(values){let chk=1;for(const v of values){const b=chk>>25;chk=((chk&0x1ffffff)<<5)^v;for(let i=0;i<5;i++)if((b>>i)&1)chk^=[0x3b6a57b2,0x26508e6d,0x1ea119fa,0x3d4233dd,0x2a1462b3][i];}return chk;}
function hrpExpand(h){const r=[];for(let i=0;i<h.length;i++)r.push(h.charCodeAt(i)>>5);r.push(0);for(let i=0;i<h.length;i++)r.push(h.charCodeAt(i)&31);return r;}
function verify(h,d){return polymod(hrpExpand(h).concat(d))===1;}
function createChecksum(h,d){const v=hrpExpand(h).concat(d).concat([0,0,0,0,0,0]);const m=polymod(v)^1;const r=[];for(let i=0;i<6;i++)r.push((m>>5*(5-i))&31);return r;}
function bech32Decode(s){s=s.toLowerCase();const p=s.lastIndexOf('1');const hrp=s.slice(0,p);const data=[];for(const c of s.slice(p+1)){const idx=CHARSET.indexOf(c);if(idx<0)return null;data.push(idx);}if(!verify(hrp,data))return null;return {hrp,data:data.slice(0,-6)};}
function bech32Encode(hrp,data){const chk=createChecksum(hrp,data);let s=hrp+'1';for(const d of data.concat(chk))s+=CHARSET[d];return s;}
function convertBits(data,from,to,pad){let acc=0,bits=0;const ret=[];const maxv=(1<<to)-1;for(const value of data){acc=(acc<<from)|value;bits+=from;while(bits>=to){bits-=to;ret.push((acc>>bits)&maxv);}}if(pad&&bits>0)ret.push((acc<<(to-bits))&maxv);else if(!pad&&(bits>=from||((acc<<(to-bits))&maxv)))return null;return ret;}
export function ase1ToHex(a){const d=bech32Decode(a);if(!d)return null;const b=convertBits(d.data,5,8,false);if(!b)return null;return '0x'+b.map(x=>x.toString(16).padStart(2,'0')).join('');}
export function hexToAse1(h){const hx=h.replace(/^0x/,'');const b=[];for(let i=0;i<hx.length;i+=2)b.push(parseInt(hx.slice(i,i+2),16));const d=convertBits(b,8,5,true);return bech32Encode('ase',d);}
// Return [givenForm, otherForm] lowercased for a query address. Lets an
// address lookup match rows stored under EITHER ase1 or 0x hex (the indexer
// stores a tx's from/to in whatever form the node emits — mixed). Falls back
// to [addr, addr] if the address can't be converted.
export function addrForms(address) {
  const a = (address || '').toLowerCase();
  try {
    if (a.startsWith('ase1')) { const h = ase1ToHex(a); return h ? [a, h] : [a, a]; }
    if (a.startsWith('0x'))   { const b = hexToAse1(a); return b ? [a, b] : [a, a]; }
  } catch { /* fall through */ }
  return [a, a];
}
