// Fictional catalogue shared by the demonstration storefronts. Brands are invented.
// base is the reference price in dollars; drift is the typical daily price erosion.

function gtin13(id) {
  const body = '5901234' + String(id * 137 + 10000).padStart(5, '0');
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 ? 3 : 1);
  return body + ((10 - (sum % 10)) % 10);
}

const L = 'Laptops';
const P = 'Phones';
const A = 'Audio';
const M = 'Monitors';
const H = 'Smart Home';

// [brand, model, category, noun, base, drift, units[], size, extra, color, launchDrop]
const rows = [
  ['Kestrel', 'K14 Pro', L, 'Laptop', 1299, -0.0004, ['16GB', '512GB'], '14"', '', 'Graphite'],
  ['Kestrel', 'K14 Pro Max', L, 'Laptop', 1799, -0.0004, ['32GB', '1TB'], '14"', '', 'Graphite'],
  ['Kestrel', 'K14', L, 'Laptop', 749, -0.0003, ['8GB', '256GB'], '14"', '', 'Silver'],
  ['Orbis', 'Slate 13', L, 'Laptop', 1099, -0.0003, ['16GB', '512GB'], '13"', '', 'Sand'],
  ['Orbis', 'Slate 13', L, 'Laptop', 1349, -0.0003, ['16GB', '1TB'], '13"', '', 'Sand'],
  ['Nimbus', 'Air 15', L, 'Laptop', 999, -0.0005, ['16GB', '512GB'], '15"', '', 'Silver'],
  ['Halcyon', 'H9', P, 'Smartphone', 699, -0.0006, ['128GB'], '', '', 'Midnight', 0.1],
  ['Halcyon', 'H9', P, 'Smartphone', 799, -0.0006, ['256GB'], '', '', 'Midnight', 0.1],
  ['Halcyon', 'H9 Pro', P, 'Smartphone', 999, -0.0006, ['256GB'], '', '', 'Titanium'],
  ['Vireo', 'V5', P, 'Smartphone', 449, -0.0005, ['128GB'], '', '', 'Coral'],
  ['Vireo', 'V5 Plus', P, 'Smartphone', 579, -0.0005, ['256GB'], '', '', 'Coral'],
  ['Nimbus', 'N3', P, 'Smartphone', 349, -0.0004, ['128GB'], '', '', 'Slate'],
  ['Sonar', 'S1', A, 'Wireless Headphones', 249, -0.0002, [], '', 'ANC', 'Black'],
  ['Sonar', 'S1', A, 'Wireless Headphones', 249, -0.0002, [], '', 'ANC', 'Ivory'],
  ['Sonar', 'Buds Pro', A, 'Earbuds', 179, -0.0002, [], '', '', 'White'],
  ['Sonar', 'Buds Lite', A, 'Earbuds', 79, -0.0001, [], '', '', 'White'],
  ['Tessera', 'T200', A, 'Soundbar', 399, -0.0003, [], '', '', 'Black'],
  ['Tessera', 'P2', A, 'Portable Speaker', 129, -0.0001, [], '', '', 'Olive'],
  ['Argent', 'A27Q', M, 'Monitor', 349, -0.0003, ['165Hz'], '27"', 'QHD', 'Black'],
  ['Argent', 'A27U', M, 'Monitor', 499, -0.0003, ['60Hz'], '27"', 'UHD', 'Black'],
  ['Argent', 'A32U', M, 'Monitor', 649, -0.0003, ['60Hz'], '32"', 'UHD', 'Black'],
  ['Prism', 'P24F', M, 'Monitor', 179, -0.0002, ['144Hz'], '24"', 'FHD', 'Black'],
  ['Prism', 'P34W', M, 'Monitor', 599, -0.0003, ['100Hz'], '34"', 'UWQHD', 'Black'],
  ['Prism', 'P27Q', M, 'Monitor', 299, -0.0003, ['144Hz'], '27"', 'QHD', 'White'],
  ['Lumeo', 'Hub 2', H, 'Smart Home Hub', 129, -0.0001, [], '', '', 'White'],
  ['Lumeo', 'Bulb Kit', H, 'Smart Bulb 4-Pack', 59, -0.0001, [], '', '', 'White'],
  ['Warden', 'Cam 2K Indoor', H, 'Security Camera', 49, -0.0001, [], '', '', 'White'],
  ['Warden', 'Cam 2K Outdoor', H, 'Security Camera', 99, -0.0001, [], '', '', 'Black'],
  ['Thermia', 'T3', H, 'Smart Thermostat', 189, -0.0002, [], '', '', 'Black'],
  ['Warden', 'Doorbell Pro', H, 'Video Doorbell', 169, -0.0002, [], '', '', 'Black'],
  ['Kestrel', 'K14 Pro Charger', L, 'Charger 65W', 59, -0.0001, [], '', '', 'Black'],
];

export const CATALOG = rows.map((r, i) => ({
  id: i + 1,
  brand: r[0],
  model: r[1],
  category: r[2],
  noun: r[3],
  base: r[4],
  drift: r[5],
  units: r[6],
  size: r[7],
  extra: r[8],
  color: r[9],
  launchDrop: r[10] || 0,
  gtin: gtin13(i + 1),
}));

/** Display titles differ per store on purpose: matching must cope with them. */
export const TITLES = {
  lumen: (p) => {
    const ram = p.units.find((u) => /GB$/.test(u) && Number(u.replace('GB', '')) <= 32 && p.units.length > 1);
    const rest = p.units.filter((u) => u !== ram);
    const spec = ram ? `${ram} RAM ${rest.join(' ')} SSD` : p.units.join(' ');
    const size = p.size ? `${p.size.replace('"', '')}-inch ` : '';
    return [p.brand, p.model, size + p.noun, p.extra, spec].filter(Boolean).join(' ').replace(/\s+/g, ' ') + `, ${p.color}`;
  },
  gridline: (p) =>
    [p.brand.toUpperCase(), p.model.replace(/\s+/g, '-').toUpperCase(), p.size, p.extra, p.units.join('/'), p.color]
      .filter(Boolean)
      .join(' '),
  voltpost: (p) => `${p.brand} ${p.model} ${p.noun}${p.units.length || p.size ? ` (${[p.size, p.extra, ...p.units].filter(Boolean).join(', ')})` : ''}`,
};
