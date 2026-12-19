const PROVINCES = ['Eastern Cape','Free State','Gauteng','KwaZulu-Natal','Limpopo','Mpumalanga','Northern Cape','North West','Western Cape'];
const SUBJECTS = ['Maths','Physics','Accounting'];
const cleanSubjects = arr => [...new Set((Array.isArray(arr) ? arr : []).map(s => SUBJECTS.find(x => x.toLowerCase() === String(s).trim().toLowerCase())).filter(Boolean))];
// ---- the function that goes into server.js ----
function cleanTeaching(v, defProvince, defDistrict) {
  const out = [];
  const idx = new Map();
  const dp = PROVINCES.find(p => p.toLowerCase() === String(defProvince || '').toLowerCase()) || '';
  const dd = String(defDistrict || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  for (const x of Array.isArray(v) ? v : []) {
    const school = String((x && x.school) || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (school.length < 2) continue;
    const province = PROVINCES.find(p => p.toLowerCase() === String((x && x.province) || '').toLowerCase()) || dp;
    const district = String((x && x.district) || '').replace(/\s+/g, ' ').trim().slice(0, 80) || dd;
    const subs = cleanSubjects(x && x.subjects);
    const k = [province, district, school].join('|').toLowerCase();
    if (idx.has(k)) {
      const e = out[idx.get(k)];
      e.subjects = [...new Set([...e.subjects, ...subs])];
    } else {
      idx.set(k, out.length);
      out.push({ province, district, school, subjects: subs });
    }
  }
  return out;
}
// ---- tests ----
const r = cleanTeaching([
  { school: 'Phakama High', province: 'gauteng', district: 'Tshwane South', subjects: ['maths'] },
  { school: 'Phakama  High', province: 'Gauteng', district: 'tshwane south', subjects: ['Physics'] },   // same school, merged
  { school: 'Phakama High', province: 'Free State', district: 'Mangaung', subjects: ['Accounting'] },    // same name, other province
  { school: 'Old school', subjects: ['Maths'] },                                                          // inherits the defaults
  { school: 'x' }
], 'Limpopo', 'Vhembe');
console.log(JSON.stringify(r, null, 1));
const ok = r.length === 3 && r[0].subjects.join() === 'Maths,Physics' && r[1].province === 'Free State' && r[2].province === 'Limpopo' && r[2].district === 'Vhembe';
console.log(ok ? 'CLEAN_TEACHING_OK' : 'CLEAN_TEACHING_FAIL');
