// Seed data for DEMO mode.
//
// DEALERS are invented. Names are deliberately fictional and phone numbers use the
// non-routable pattern +91 00000 0000X so nothing can ever dial a real person.
//
// PARTS is a reference list of common MRO items. Bearing, belt and seal entries use
// generic size/series designations (brand-neutral); contactor entries are
// manufacturer catalogue numbers. Treat this as demo reference data and verify
// against the manufacturer's catalogue before relying on it for a real order.

export const DEALERS = [
  {
    name: 'Kalpavriksha Bearing House (Fictional)',
    phone: '+91 00000 00001',
    area: 'Peenya Industrial Area, Bengaluru',
    language: 'kn',
    specialties: ['bearings', 'seals'],
  },
  {
    name: 'Shree Ganesha Transmission Stores (Fictional)',
    phone: '+91 00000 00002',
    area: 'Peenya 2nd Stage, Bengaluru',
    language: 'hi',
    specialties: ['belts', 'bearings'],
  },
  {
    name: 'Nandi Electricals & Switchgear (Fictional)',
    phone: '+91 00000 00003',
    area: 'Peenya 1st Stage, Bengaluru',
    language: 'en',
    specialties: ['contactors'],
  },
  {
    name: 'Tungabhadra Industrial Supplies (Fictional)',
    phone: '+91 00000 00004',
    area: 'Peenya 3rd Phase, Bengaluru',
    language: 'kn',
    specialties: ['bearings', 'belts', 'seals', 'contactors'],
  },
  {
    name: 'Rajdhani Seal & Gasket Co. (Fictional)',
    phone: '+91 00000 00005',
    area: 'Peenya 4th Phase, Bengaluru',
    language: 'hi',
    specialties: ['seals'],
  },
  {
    name: 'Vishwakarma Power Parts (Fictional)',
    phone: '+91 00000 00006',
    area: 'Peenya Industrial Area, Bengaluru',
    language: 'en',
    specialties: ['contactors', 'bearings'],
  },
];

export const PARTS = [
  // Deep groove ball bearings and others (ISO designations)
  { part_no: '6201-2RS', category: 'bearings', description: 'Deep groove ball bearing, 12x32x10 mm, rubber sealed both sides', common_brands: ['SKF', 'NSK', 'FAG', 'NTN'] },
  { part_no: '6202-2RS', category: 'bearings', description: 'Deep groove ball bearing, 15x35x11 mm, rubber sealed both sides', common_brands: ['SKF', 'NSK', 'FAG', 'NTN'] },
  { part_no: '6203-2RS', category: 'bearings', description: 'Deep groove ball bearing, 17x40x12 mm, rubber sealed both sides', common_brands: ['SKF', 'NSK', 'FAG', 'NTN'] },
  { part_no: '6204-2RS', category: 'bearings', description: 'Deep groove ball bearing, 20x47x14 mm, rubber sealed both sides', common_brands: ['SKF', 'NSK', 'FAG', 'NTN'] },
  { part_no: '6205-2RS', category: 'bearings', description: 'Deep groove ball bearing, 25x52x15 mm, rubber sealed both sides', common_brands: ['SKF', 'NSK', 'FAG', 'NTN'] },
  { part_no: '6205-ZZ', category: 'bearings', description: 'Deep groove ball bearing, 25x52x15 mm, metal shielded both sides', common_brands: ['SKF', 'NSK', 'FAG', 'NTN'] },
  { part_no: '6206-2RS', category: 'bearings', description: 'Deep groove ball bearing, 30x62x16 mm, rubber sealed both sides', common_brands: ['SKF', 'NSK', 'FAG', 'NTN'] },
  { part_no: '6305-2RS', category: 'bearings', description: 'Deep groove ball bearing, 25x62x17 mm, rubber sealed both sides', common_brands: ['SKF', 'NSK', 'FAG', 'NTN'] },
  { part_no: '6306-2RS', category: 'bearings', description: 'Deep groove ball bearing, 30x72x19 mm, rubber sealed both sides', common_brands: ['SKF', 'NSK', 'FAG', 'NTN'] },
  { part_no: '22210', category: 'bearings', description: 'Spherical roller bearing, 50x90x23 mm', common_brands: ['SKF', 'FAG', 'NSK', 'Timken'] },

  // V-belts (section + nominal length designation)
  { part_no: 'A42', category: 'belts', description: 'Classical V-belt, A section (13 mm), 42 in nominal', common_brands: ['Fenner', 'Gates', 'Optibelt'] },
  { part_no: 'A50', category: 'belts', description: 'Classical V-belt, A section (13 mm), 50 in nominal', common_brands: ['Fenner', 'Gates', 'Optibelt'] },
  { part_no: 'B48', category: 'belts', description: 'Classical V-belt, B section (17 mm), 48 in nominal', common_brands: ['Fenner', 'Gates', 'Optibelt'] },
  { part_no: 'B60', category: 'belts', description: 'Classical V-belt, B section (17 mm), 60 in nominal', common_brands: ['Fenner', 'Gates', 'Optibelt'] },
  { part_no: 'C75', category: 'belts', description: 'Classical V-belt, C section (22 mm), 75 in nominal', common_brands: ['Fenner', 'Gates', 'Optibelt'] },
  { part_no: 'SPZ1000', category: 'belts', description: 'Wedge belt, SPZ section, 1000 mm datum length', common_brands: ['Fenner', 'Gates', 'Optibelt'] },
  { part_no: 'SPA1250', category: 'belts', description: 'Wedge belt, SPA section, 1250 mm datum length', common_brands: ['Fenner', 'Gates', 'Optibelt'] },

  // Rotary shaft oil seals (bore x OD x width, TC = double lip with metal case rubber covered)
  { part_no: 'TC 20x35x7', category: 'seals', description: 'Oil seal, double lip, 20x35x7 mm, NBR', common_brands: ['NOK', 'SKF', 'Freudenberg'] },
  { part_no: 'TC 25x40x7', category: 'seals', description: 'Oil seal, double lip, 25x40x7 mm, NBR', common_brands: ['NOK', 'SKF', 'Freudenberg'] },
  { part_no: 'TC 30x47x7', category: 'seals', description: 'Oil seal, double lip, 30x47x7 mm, NBR', common_brands: ['NOK', 'SKF', 'Freudenberg'] },
  { part_no: 'TC 35x52x7', category: 'seals', description: 'Oil seal, double lip, 35x52x7 mm, NBR', common_brands: ['NOK', 'SKF', 'Freudenberg'] },
  { part_no: 'TC 40x62x8', category: 'seals', description: 'Oil seal, double lip, 40x62x8 mm, NBR', common_brands: ['NOK', 'SKF', 'Freudenberg'] },
  { part_no: 'TC 45x62x8', category: 'seals', description: 'Oil seal, double lip, 45x62x8 mm, NBR', common_brands: ['NOK', 'SKF', 'Freudenberg'] },
  { part_no: 'TC 50x72x10', category: 'seals', description: 'Oil seal, double lip, 50x72x10 mm, NBR', common_brands: ['NOK', 'SKF', 'Freudenberg'] },

  // Contactors (manufacturer catalogue numbers)
  { part_no: 'LC1D09M7', category: 'contactors', description: 'Schneider TeSys D contactor, 9 A AC-3, 3P, 220 V AC coil', common_brands: ['Schneider Electric'] },
  { part_no: 'LC1D18M7', category: 'contactors', description: 'Schneider TeSys D contactor, 18 A AC-3, 3P, 220 V AC coil', common_brands: ['Schneider Electric'] },
  { part_no: 'LC1D32M7', category: 'contactors', description: 'Schneider TeSys D contactor, 32 A AC-3, 3P, 220 V AC coil', common_brands: ['Schneider Electric'] },
  { part_no: '3RT2015-1AP01', category: 'contactors', description: 'Siemens SIRIUS 3RT2 contactor, size S00, 7 A AC-3, 230 V AC coil', common_brands: ['Siemens'] },
  { part_no: '3RT2026-1AP00', category: 'contactors', description: 'Siemens SIRIUS 3RT2 contactor, size S0, 25 A AC-3, 230 V AC coil', common_brands: ['Siemens'] },
  { part_no: 'MNX 18', category: 'contactors', description: 'L&T MNX power contactor, 18 A AC-3, 3P (coil voltage to specify)', common_brands: ['Lauritz Knudsen (L&T)'] },
];
