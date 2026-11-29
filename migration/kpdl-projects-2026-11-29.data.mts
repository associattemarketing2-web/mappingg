// Kolte Patil (KPDL) portfolio sheets — "KPDL PUNE PORTFOLIO AUGUST 2026" and "KPDL MUMBAI PORTFOLIO AUGUST 2026" —
// as structured intake data. Read by migration/kpdl-go-live-2026-11-29.mts.
//
// Prices are the sheet's starting quote prices (floor rise, PLC & maintenance extra). Offer on every project: CLP.
// Possession cells the sheet typed as "26-Dec" / "31-Dec" / "28-Mar" are Excel's reading of Dec-26 / Dec-31 / Mar-28.
//
// unit tuple: [configuration, carpet area, price]
// sub: id of an existing live submission to update instead of creating a new project.
// near: id of an existing map pin on the same campus — the new pin is placed beside it.
// at: [lat, lng] of the project from Google Maps (Places search, 29 Nov 2026).

export type Unit = [config: string, area: string, price: string];
export interface KpdlProject {
  key: string;
  name: string;
  sub?: string;
  near?: string;
  at?: [number, number];
  pinNote?: string;
  city: string;
  state: string;
  locality: string;
  address: string;
  type: 'Residential';
  cs: 'Under Construction';
  sales?: string;
  poss: string;
  land?: number;
  towers?: number;
  floors?: number;
  desc: string;
  usps: string[];
  amen: string[];
  units: Unit[];
  conn?: string;
  extra?: [string, string][];
}

const PIN = {
  echoesPh1: 'f66d0b56-3d0e-49fa-bbf9-8a52bbe03249',
  vyanaT1: '2dddd387-1d3b-4793-925e-236b8364a4d9',
};
const SUB = {
  manor: '5fb59945-31cc-41af-9a05-cb97fbc1e113',
  springshire: '849b83f2-d56a-4437-8058-8be4bf9f67d1',
  serenova: '1677b90f-19f9-4d5c-a903-c3b99b1fbd2a',
  vivere: 'e5ffb83d-837e-42bf-b544-dd4fd90a205a',
};

const SECURE = ['Gated Community', '24x7 Security'];

// ---------------------------------------------------------------- Life Republic Township (Hinjewadi – Marunji)
const LR_USPS = [
  '400+ acre integrated township', '~4.5 km from Hinjewadi IT Park', '30,000+ residents — an established community',
  'Green, spacious & sustainable living', 'School within the township', 'Retail & daily-convenience infrastructure',
  'Healthcare & essential facilities', 'Clubhouse & lifestyle amenities', 'Excellent connectivity to the Expressway & Pune',
  'Security & professional maintenance — convenient for owners living overseas',
  'Strong rental potential — suitable for NRI investors', 'Capital appreciation from the growth of the Tathawade–Hinjewadi belt',
];
const LR_AMEN = ['Clubhouse', 'School in Township', 'Retail / Shops', 'Healthcare', ...SECURE];
const LR_CONN = 'Life Republic Township, Jambe–Marunji (Hinjewadi). ~4.5 km from Hinjewadi IT Park (Rajiv Gandhi Infotech Park); good connectivity to the Mumbai–Pune Expressway and the Tathawade–Wakad belt.';
const LR = { city: 'Pune', state: 'Maharashtra', locality: 'Life Republic, Hinjewadi', type: 'Residential', cs: 'Under Construction' } as const;
const lrAddress = 'Life Republic Township, Jambe, Tathawade–Hinjewadi, Pune, Maharashtra 411033';

export const PROJECTS: KpdlProject[] = [
  {
    ...LR, key: 'r34-duet', name: 'Life Republic R34 Duet', sub: '32d4f6d0-e29f-4935-b1b4-083d158c3920', at: [18.6304419, 73.7116091], address: lrAddress,
    poss: 'Dec 2030', land: 5.69, floors: 34,
    desc: 'Duet is sector R34 of Kolte Patil\'s 400+ acre Life Republic township near Hinjewadi — a 5.69-acre G+3P+34 storey development of 2 BHK homes (740–766 sq ft carpet) in Towers B & C, on a construction-linked plan with possession from Dec 2030.',
    usps: LR_USPS, amen: LR_AMEN, conn: LR_CONN,
    units: [['2 BHK', '740 sq ft', '₹77 Lakh onwards'], ['2 BHK', '766 sq ft', '₹79 Lakh onwards']],
    extra: [['Towers available', 'B & C'], ['Elevation', 'G+3P+34 floors']],
  },
  {
    ...LR, key: 'r5-canvas', name: 'Life Republic R5 Canvas', sub: '408b8147-b0be-46a5-9f0b-869d824097e1', at: [18.6262609, 73.7121853], address: lrAddress,
    poss: 'Dec 2030', land: 6.24, floors: 31,
    desc: 'Canvas is sector R5 of Kolte Patil\'s Life Republic township near Hinjewadi — a 6.24-acre G+3P+31 storey development of large 3 BHK and 4 BHK homes (1,335–2,030 sq ft carpet) in Towers A, B & C, with possession from Dec 2030.',
    usps: LR_USPS, amen: LR_AMEN, conn: LR_CONN,
    units: [
      ['3 BHK', '1,335 sq ft', '₹1.59 Cr onwards'], ['3 BHK', '1,452 sq ft', '₹1.69 Cr onwards'],
      ['3 BHK', '1,496 sq ft', '₹1.79 Cr onwards'], ['3.5 BHK', '1,710 sq ft', 'Sold out'],
      ['4 BHK', '2,030 sq ft', '₹2.59 Cr onwards'],
    ],
    extra: [['Towers available', 'A, B & C'], ['Elevation', 'G+3P+31 floors']],
  },
  {
    ...LR, key: 'r14-qrious', name: 'Life Republic R14 Qrious', sub: '4076ad2b-fc7c-43a6-a1fd-34a6da9e4b17', at: [18.6297292, 73.7105447], address: lrAddress,
    poss: 'Jun 2030', land: 7.58, floors: 36,
    desc: 'Qrious is sector R14 of Kolte Patil\'s Life Republic township near Hinjewadi — a 7.58-acre G+3P+36 storey development of 2 BHK and 3 BHK homes (813–1,230 sq ft carpet) in Towers A & B, with possession from Jun 2030.',
    usps: LR_USPS, amen: LR_AMEN, conn: LR_CONN,
    units: [
      ['2 BHK', '813 sq ft', '₹83 Lakh onwards'], ['2 BHK', '900 sq ft', '₹93 Lakh onwards'],
      ['3 BHK', '1,116 sq ft', '₹1.17 Cr onwards'], ['3 BHK', '1,230 sq ft', '₹1.29 Cr onwards'],
    ],
    extra: [['Towers available', 'A & B'], ['Elevation', 'G+3P+36 floors']],
  },
  {
    ...LR, key: 'r31-echoes-ph2', name: 'Life Republic R31 Echoes – Phase 2', sub: '3c06b940-7a61-4c55-8ceb-aed081dc3130', near: PIN.echoesPh1, address: lrAddress,
    poss: 'Dec 2030', floors: 22,
    desc: 'Phase 2 of Echoes, sector R31 of Kolte Patil\'s Life Republic township near Hinjewadi — 2 BHK and 2.5 BHK homes (837–963 sq ft carpet) in Towers A (B+G+4P+22) and E (G+12), with possession from Dec 2030.',
    usps: LR_USPS, amen: LR_AMEN, conn: LR_CONN,
    units: [['2 BHK', '837 sq ft', '₹87 Lakh onwards'], ['2.5 BHK', '963 sq ft', '₹1.09 Cr onwards']],
    extra: [['Towers available', 'A & E'], ['Elevation', 'Tower A: B+G+4P+22 floors · Tower E: G+12 floors']],
  },

  // ---------------------------------------------------------------- Little Earth (Kiwale)
  {
    key: 'little-earth', name: 'Little Earth', sub: 'd63ec54f-95d4-40d0-9ba6-b00794fe86b1', at: [18.6669735, 73.7181323],
    city: 'Pune', state: 'Maharashtra', locality: 'Kiwale',
    address: 'Survey No. 19, Masulkar City, Mumbai–Pune Highway, near MCA International Cricket Stadium, Kiwale, Pune, Maharashtra 412101',
    type: 'Residential', cs: 'Under Construction', land: 25,
    poss: 'B11 & C10/C11: Dec 2026 · B7: Dec 2031 · C13 & C14: Jun 2028',
    desc: 'Little Earth is Kolte Patil\'s 25-acre gated community at Kiwale on the Wakad–Tathawade corridor, with 2, 2.5 and 3 BHK homes (681–1,092 sq ft carpet) across towers B7, B11, C10/C11 and C13 & C14, close to Hinjewadi and the Mumbai–Pune Expressway.',
    usps: [
      'Premium gated community — secure & well-planned living', 'Strategic location in the Wakad–Tathawade corridor',
      'Excellent connectivity — Hinjewadi, Mumbai–Pune Expressway & key Pune areas', 'Close to IT & employment hubs — ideal for working professionals',
      'Green & spacious environment', 'Clubhouse, fitness, sports & leisure facilities', 'Schools, healthcare & daily conveniences nearby',
      'Security & professional maintenance — convenient for owners living overseas',
    ],
    amen: ['Clubhouse', 'Gym', 'Sports Court', ...SECURE],
    conn: 'Kiwale, on the Mumbai–Pune Highway near the MCA International Cricket Stadium. Easy access to Hinjewadi, the Mumbai–Pune Expressway, Wakad and Tathawade.',
    units: [
      ['2 BHK', '816 sq ft (B11, 22 floors)', '₹73 – 76 Lakh onwards'],
      ['3 BHK', '1,074 & 1,081 sq ft (B11)', '₹96 – 97 Lakh onwards'],
      ['2 BHK', '815 sq ft (C10/C11)', '₹73 – 76 Lakh onwards'],
      ['2 BHK', '813 sq ft (B7)', '₹80 Lakh onwards'],
      ['3 BHK', '1,092 sq ft (B7)', '₹1.08 Cr onwards'],
      ['3 BHK', '1,024 / 1,077 sq ft (C10/C11)', '₹92 – 95 Lakh onwards'],
      ['2 BHK', '681 & 711 sq ft (C13 & C14)', '₹62 – 65 Lakh onwards'],
      ['2.5 BHK', '860 sq ft (C13 & C14)', '₹77 Lakh onwards'],
      ['3 BHK', '947 & 949 sq ft (C13 & C14)', '₹85 Lakh onwards'],
    ],
  },

  // ---------------------------------------------------------------- 24K Altura (Baner)
  {
    key: '24k-altura', name: '24K Altura', sub: '7f73d9d1-a58c-484f-ab7d-8d4a5b02e701', at: [18.5541852, 73.7728611],
    city: 'Pune', state: 'Maharashtra', locality: 'Baner',
    address: 'Pan Card Club Road, Baner, Pune, Maharashtra 411069', type: 'Residential', cs: 'Under Construction',
    poss: 'Towers A/B: Mar 2028 · Towers C/D: Mar 2029', land: 7, floors: 31,
    desc: '24K Altura is Kolte Patil\'s 7-acre luxury development on Pan Card Club Road, Baner — 3 BHK Elite and Grand homes in Towers B & D (G+3P+2E deck+31) and 4 BHK and 5 BHK duplex residences in Towers A & C (G+3P+1E deck+31), 1,136–3,144 sq ft carpet. Inventory is available on higher floors.',
    usps: [
      'Prime Baner–Balewadi location', 'Premium 3, 4 & 5 BHK residences', 'Close to IT & business hubs',
      'Excellent city & highway connectivity', 'Luxury living with open spaces', 'Premium lifestyle amenities',
      'Secure gated community', 'Ideal for end-use & investment', 'Strong rental & appreciation potential',
      'Convenient NRI ownership & future-use option',
    ],
    amen: SECURE,
    conn: 'Pan Card Club Road, Baner–Balewadi. Close to the Baner–Balewadi business district, Hinjewadi IT Park and the Mumbai–Bangalore Highway.',
    units: [
      ['3 BHK', '1,136 sq ft (Elite, Towers B & D)', '₹2.60 Cr onwards'],
      ['3 BHK', '1,363 sq ft (Grand, Towers B & D)', '₹2.90 Cr onwards'],
      ['4 BHK', '1,695 & 1,737 sq ft (Towers A & C)', '₹3.70 Cr onwards'],
      ['5 BHK Duplex', '3,065 & 3,144 sq ft (Towers A & C)', '₹8.50 Cr + maintenance'],
    ],
    extra: [['Elevation', 'B & D: G+3P+2E deck+31 floors · A & C: G+3P+1E deck+31 floors'], ['Inventory', 'Available on higher floors']],
  },

  // ---------------------------------------------------------------- 24K Manor (Pimple Nilakh) — live as "24K Manor - Tower A"
  {
    key: '24k-manor', name: '24K Manor', sub: SUB.manor,
    city: 'Pune', state: 'Maharashtra', locality: 'Pimple Nilakh',
    address: 'New DP Road, Ingawale Nagar, Pimple Nilakh, Pimpri-Chinchwad, Maharashtra 411027', type: 'Residential', cs: 'Under Construction',
    poss: 'Jun 2028',
    desc: '24K Manor is Kolte Patil\'s luxury residence on New DP Road, Pimple Nilakh, with city-facing and defence-area-facing 3, 4 and 4.5 BHK homes (1,433–2,240 sq ft carpet) and 4 BHK Jodi residences of 3,663 sq ft with four car parks, across Towers A, B & C.',
    usps: [
      'Prime Pimple Nilakh location', 'Luxury 3 & 4 BHK residences', 'Close to IT & business hubs', 'Excellent connectivity',
      'Premium, spacious living', 'Exclusive lifestyle amenities', 'Secure gated community', 'Ideal for premium end-use',
      'Strong rental & appreciation potential', 'Great NRI investment & second-home option',
    ],
    amen: SECURE,
    conn: 'New DP Road, Pimple Nilakh — close to Baner, Aundh, Wakad and Hinjewadi IT Park.',
    units: [
      ['3 BHK', '1,433 sq ft (city facing)', '₹2.75 Cr onwards'],
      ['4 BHK', '1,823 sq ft (defence area facing)', '₹3.60 Cr onwards'],
      ['4 BHK', '1,770 sq ft (city facing)', '₹3.40 Cr onwards'],
      ['4.5 BHK', '2,240 sq ft (defence area facing)', '₹4.50 Cr onwards'],
      ['4 BHK Jodi', '3,663 sq ft (with 4 car parks)', '₹7.10 Cr onwards'],
    ],
    extra: [['Towers available', 'A, B & C']],
  },

  // ---------------------------------------------------------------- The Winds (Bhugaon)
  {
    key: 'the-winds', name: 'The Winds', sub: '80d61c65-facb-4de1-acae-c6588a27d3fa', at: [18.5067409, 73.7463383],
    city: 'Pune', state: 'Maharashtra', locality: 'Bhugaon',
    address: 'Siddhivinayak Vihar, Bhugaon, near Bavdhan, Pune, Maharashtra 412115', type: 'Residential', cs: 'Under Construction',
    poss: 'Dec 2031', towers: 5,
    desc: 'The Winds is Kolte Patil\'s five-tower residential project at Bhugaon, beyond Bavdhan, with 2 and 3 BHK homes (770–1,149 sq ft carpet) surrounded by hills and greenery, close to Kothrud and Baner.',
    usps: [
      'Prime Bhugaon location', 'Nature-centric & peaceful living', 'Premium 2 & 3 BHK homes',
      'Excellent connectivity to Kothrud & Baner', 'Easy access to the Mumbai–Pune Expressway', 'Surrounded by hills & greenery',
      'Lifestyle-focused amenities', 'Secure gated community', 'Ideal for family living', 'Good long-term investment potential',
    ],
    amen: SECURE,
    conn: 'Bhugaon, off the Pune–Paud Road beyond Bavdhan. Quick access to Kothrud, Baner and the Mumbai–Pune Expressway (Chandani Chowk).',
    units: [
      ['2 BHK', '836 sq ft (T2)', '₹92 Lakh onwards'], ['3 BHK', '1,149 sq ft (T2)', '₹1.30 Cr onwards'],
      ['2 BHK', '877 / 811 sq ft (T3)', '₹99.5 Lakh / ₹92 Lakh onwards'],
      ['2 BHK', '877 / 770 sq ft (T1)', '₹99.5 Lakh / ₹87 Lakh onwards'],
    ],
    extra: [['Towers available', 'T1, T2 & T3']],
  },

  // ---------------------------------------------------------------- The Reserve – Phase 1 – Vyana (beside Nanded City)
  {
    key: 'reserve-vyana', name: 'The Reserve – Vyana Phase 1 (T5, T6, T7)', sub: 'bce8fe26-686a-4581-9524-5d61e6447ef6', near: PIN.vyanaT1,
    city: 'Pune', state: 'Maharashtra', locality: 'Sinhagad Road (Nanded City)',
    address: 'Vadgaon Khurd, Nanded Fata, Sinhagad Road, beside Nanded City, Pune, Maharashtra 411068', type: 'Residential', cs: 'Under Construction',
    poss: 'Dec 2031', land: 22, floors: 21,
    desc: 'Towers T5, T6 and T7 of Vyana, Phase 1 of Kolte Patil\'s 22-acre The Reserve beside Nanded City on Sinhagad Road — 2, 2.5 and 3 BHK homes (765–1,001 sq ft carpet) in 2B+S+21 storey towers.',
    usps: [
      'Next to Nanded City', 'Premium residences with spacious layouts', 'Green & serene surroundings',
      'Excellent connectivity to Katraj & Sinhagad Road', 'Easy access to key Pune locations', 'Premium lifestyle amenities',
      'Secure gated community', 'Ideal for family & end-use', 'Strong long-term investment potential',
      'Attractive NRI second-home / investment option',
    ],
    amen: SECURE,
    conn: 'Sinhagad Road at Nanded Fata, beside Nanded City. Good access to Katraj, Warje, the Mumbai–Bangalore Highway and central Pune.',
    units: [
      ['2 BHK', '765 – 818 sq ft (T5)', '₹82 – 87 Lakh'],
      ['2 & 3 BHK', '1,001 sq ft (T6)', '₹1.05 – 1.10 Cr'],
      ['2.5 BHK', '932 – 934 sq ft (T7)', '₹97 Lakh – 1.02 Cr'],
    ],
    extra: [['Elevation', '2B+S+21 floors']],
  },

  // ---------------------------------------------------------------- Springshire (Wagholi) — live
  {
    key: 'springshire', name: 'Springshire Wagholi', sub: SUB.springshire,
    city: 'Pune', state: 'Maharashtra', locality: 'Wagholi',
    address: '', type: 'Residential', cs: 'Under Construction',
    poss: 'Mar 2028', land: 4.75, towers: 6, floors: 13,
    desc: 'Springshire is Kolte Patil\'s 4.75-acre, six-tower development of 13-storey buildings at Wagholi (PMC limits), with 2 BHK (782–870 sq ft) and 3 BHK (1,028 sq ft) homes in towers B4, B5 and B6.',
    usps: [
      'Prime Wagholi location within PMC limits', 'Premium 2 & 3 BHK homes', 'Green & peaceful living', 'Close to IT hubs',
      'Schools & daily conveniences nearby', 'Lifestyle & recreational amenities', 'Secure gated community', 'Ideal for family living',
      'Good rental & appreciation potential', 'Great NRI investment & future-use option',
    ],
    amen: [],
    units: [['2 BHK', '782 / 827 / 870 sq ft (B4/B5/B6)', '₹72 Lakh onwards'], ['3 BHK', '1,028 sq ft (B4/B5/B6)', '₹92 Lakh onwards']],
    extra: [['Towers available', 'B4, B5 & B6']],
  },

  // ---------------------------------------------------------------- Rose Parade (NIBM)
  {
    key: 'rose-parade', name: 'Rose Parade', sub: '23d988cd-e91f-4c8b-b669-d099d9efc210', at: [18.4783257, 73.8998299],
    pinNote: 'Placed at Rose Parade, Lane 11, Bhatnagar Colony (NIBM–Kondhwa) from Google Maps — check the exact site in the Map Editor',
    city: 'Pune', state: 'Maharashtra', locality: 'NIBM',
    address: 'Rose Parade, Lane 11, Bhatnagar Colony, NIBM–Kondhwa, Pune, Maharashtra 411048', type: 'Residential', cs: 'Under Construction',
    sales: 'Limited inventory', poss: 'Dec 2026',
    desc: 'Rose Parade is a Kolte Patil residence at NIBM, Pune, with 3 BHK homes of 1,169 sq ft and 4 BHK duplexes of 2,230 sq ft carpet. Possession Dec 2026; limited inventory.',
    usps: [
      'Strategic NIBM location', 'Spacious & well-planned homes', 'Green & peaceful surroundings', 'Excellent connectivity',
      'Close to major employment hubs', 'Lifestyle amenities', 'Secure gated community', 'Family-friendly neighbourhood',
      'Good rental & appreciation potential', 'Ideal NRI investment & future home',
    ],
    amen: SECURE,
    units: [['3 BHK', '1,169 sq ft', '₹1.48 Cr onwards'], ['4 BHK Duplex', '2,230 sq ft', '₹2.60 Cr onwards']],
  },

  // ================================================================ MUMBAI
  {
    key: 'serenova', name: 'Serenova Versova', sub: SUB.serenova,
    city: 'Mumbai', state: 'Maharashtra', locality: 'Versova, Andheri West',
    address: '', type: 'Residential', cs: 'Under Construction',
    poss: 'May 2029', land: 0.8, towers: 2, floors: 17,
    desc: 'Serenova is Kolte Patil\'s 0.8-acre, two-wing (A & B) B+G+3P+17 storey residence at Versova, Andheri West, with 2 BHK (710–713 sq ft) and 3 BHK (1,083–1,093 sq ft) homes. Possession May 2029.',
    usps: [
      'Prime Versova location with strong connectivity', 'Premium & thoughtfully planned residences', 'Serene, green & peaceful surroundings',
      'Easy access to key IT & business hubs', 'Premium lifestyle amenities', 'Gated community with enhanced security',
      'Ideal for modern family living', 'Strong end-use & rental appeal', 'Good long-term appreciation potential',
      'Excellent NRI investment & future-home option',
    ],
    amen: [],
    units: [['2 BHK', '710 – 713 sq ft', '₹3.2 Cr onwards'], ['3 BHK', '1,083 – 1,093 sq ft', '₹5 Cr onwards']],
    extra: [['Wings', 'A & B'], ['Elevation', 'B+G+3P+17 floors']],
  },
  {
    key: 'vivere', name: 'Vivere', sub: SUB.vivere,
    city: 'Mumbai', state: 'Maharashtra', locality: 'Goregaon West',
    address: 'Near Bangur Nagar, Goregaon West, Mumbai, Maharashtra 400104', type: 'Residential', cs: 'Under Construction',
    poss: 'Aug 2030', land: 1.64, towers: 2, floors: 32,
    desc: 'Vivere is Kolte Patil\'s 1.64-acre, two-wing (A & B) tower near Bangur Nagar, Goregaon West — 2B+G+1st-floor retail+2P+E-deck+32 storeys — with 2 BHK (627–725 sq ft) and 3 BHK (1,070–1,106 sq ft) homes. Possession Aug 2030.',
    usps: [
      'Prime Goregaon West location', 'Excellent Metro, Western Express Highway & airport connectivity', 'Premium 2 & 3 BHK residences',
      'Modern luxury living with premium amenities', 'Close to BKC, Andheri & key business hubs', 'Schools, malls & healthcare nearby',
      'Secure gated community', 'High rental demand & strong appreciation potential', 'Ideal for NRI investment & a future family home',
      'Spacious layouts with thoughtfully designed open spaces',
    ],
    amen: [],
    conn: 'Goregaon West near Bangur Nagar — Metro, the Western Express Highway and the airport within easy reach; close to BKC and Andheri.',
    units: [['2 BHK', '627 / 725 sq ft', '₹3.20 Cr onwards'], ['3 BHK', '1,070 / 1,106 sq ft', '₹4.20 Cr onwards']],
    extra: [['Wings', 'A & B'], ['Elevation', '2B+G+1st floor retail+2P+E deck+32 floors']],
  },

  // ================================================================ NAVI MUMBAI
  {
    key: 'la-vita', name: 'La Vita', sub: '43a1a0fa-91f0-476b-b907-6e2503a554a4', at: [19.0723314, 72.9974396],
    city: 'Navi Mumbai', state: 'Maharashtra', locality: 'Vashi Sector 2',
    address: 'Ganesh Mandir Marg, Sector 2, Vashi, Navi Mumbai, Maharashtra 400703', type: 'Residential', cs: 'Under Construction',
    sales: 'Limited inventory', poss: 'Nov 2028', land: 1, towers: 2, floors: 27,
    desc: 'La Vita is Kolte Patil\'s 1-acre, two-tower G+27 residence on Ganesh Mandir Marg, Sector 2, Vashi, with 2 BHK homes of 840 sq ft carpet, close to Vashi station and the Sion–Panvel Highway. Possession Nov 2028; limited inventory.',
    usps: [
      'Prime Vashi location', 'Excellent Navi Mumbai connectivity', 'Premium residences with modern layouts',
      'Easy access to the Sion–Panvel Highway', 'Close to Vashi railway station', 'Strong commercial & employment ecosystem',
      'Malls, schools & healthcare nearby', 'Premium lifestyle amenities', 'Secure & well-planned community',
      'Strong rental & appreciation potential', 'Ideal NRI investment & future home',
    ],
    amen: SECURE,
    conn: 'Sector 2, Vashi — close to Vashi railway station and the Sion–Panvel Highway, with malls, schools and hospitals nearby.',
    units: [['2 BHK', '840 sq ft', '₹3.2 Cr onwards']],
    extra: [['Elevation', 'G+27 floors']],
  },
];
