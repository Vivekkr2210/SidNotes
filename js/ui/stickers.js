// Curated crisp inline SVG sticker packs for SidNotes (zero external deps)

export const STICKER_PACKS = [
  {
    id: 'badges',
    label: 'Badges',
    stickers: [
      { name: 'Important', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 48"><rect x="4" y="6" width="112" height="36" rx="18" fill="#FEE2E2" stroke="#EF4444" stroke-width="3"/><text x="60" y="30" text-anchor="middle" font-family="system-ui,sans-serif" font-size="14" font-weight="800" fill="#B91C1C">IMPORTANT</text></svg>' },
      { name: 'Key Idea', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 48"><rect x="4" y="6" width="112" height="36" rx="18" fill="#FEF3C7" stroke="#F59E0B" stroke-width="3"/><text x="60" y="30" text-anchor="middle" font-family="system-ui,sans-serif" font-size="14" font-weight="800" fill="#B45309">KEY IDEA</text></svg>' },
      { name: 'Done', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 110 48"><rect x="4" y="6" width="102" height="36" rx="18" fill="#DCFCE7" stroke="#22C55E" stroke-width="3"/><text x="55" y="30" text-anchor="middle" font-family="system-ui,sans-serif" font-size="15" font-weight="800" fill="#15803D">✓ DONE</text></svg>' },
      { name: 'Review', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 48"><rect x="4" y="6" width="112" height="36" rx="18" fill="#DBEAFE" stroke="#3B82F6" stroke-width="3"/><text x="60" y="30" text-anchor="middle" font-family="system-ui,sans-serif" font-size="14" font-weight="800" fill="#1D4ED8">REVIEW</text></svg>' },
      { name: 'Exam', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 110 48"><rect x="4" y="6" width="102" height="36" rx="10" fill="#F3E8FF" stroke="#8B5CF6" stroke-width="3"/><text x="55" y="30" text-anchor="middle" font-family="system-ui,sans-serif" font-size="14" font-weight="800" fill="#6D28D9">EXAM ★</text></svg>' },
      { name: 'Check Circle', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#22C55E"/><path d="M19 33l9 9 17-18" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></svg>' },
      { name: 'Warning', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M32 6L60 56H4z" fill="#F59E0B" stroke="#B45309" stroke-width="3" stroke-linejoin="round"/><rect x="29" y="22" width="6" height="19" rx="3" fill="#fff"/><circle cx="32" cy="48" r="3.5" fill="#fff"/></svg>' },
      { name: 'Question', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#3B6EF5"/><text x="32" y="43" text-anchor="middle" font-family="system-ui,sans-serif" font-size="36" font-weight="800" fill="#fff">?</text></svg>' },
      { name: 'Cross', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#EF4444"/><path d="M22 22l20 20M42 22L22 42" stroke="#fff" stroke-width="6" stroke-linecap="round"/></svg>' },
      { name: 'Star Badge', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><polygon points="32,4 40,22 60,24 45,38 49,58 32,48 15,58 19,38 4,24 24,22" fill="#FBBF24" stroke="#D97706" stroke-width="2.5" stroke-linejoin="round"/></svg>' }
    ]
  },
  {
    id: 'study',
    label: 'Study',
    stickers: [
      { name: 'Lightbulb', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M32 6C20 6 12 15 12 26c0 8 4 14 10 18v6h20v-6c6-4 10-10 10-18C52 15 44 6 32 6z" fill="#FDE047" stroke="#CA8A04" stroke-width="3"/><rect x="22" y="50" width="20" height="5" rx="2.5" fill="#94A3B8"/><rect x="25" y="56" width="14" height="4" rx="2" fill="#64748B"/></svg>' },
      { name: 'Pin', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="19" r="13" fill="#EF4444" stroke="#B91C1C" stroke-width="3"/><circle cx="28" cy="15" r="3.5" fill="#FCA5A5"/><path d="M32 32v26" stroke="#64748B" stroke-width="5" stroke-linecap="round"/></svg>' },
      { name: 'Bookmark', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M16 6h32a4 4 0 0 1 4 4v48L32 45 12 58V10a4 4 0 0 1 4-4z" fill="#3B6EF5" stroke="#1D4ED8" stroke-width="2.5" stroke-linejoin="round"/></svg>' },
      { name: 'Sticky Note', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M8 8h48v34L42 56H8z" fill="#FEF08A" stroke="#EAB308" stroke-width="2.5" stroke-linejoin="round"/><path d="M42 42h14L42 56z" fill="#FACC15"/><path d="M16 22h32M16 32h26M16 42h18" stroke="#A16207" stroke-width="2.5" stroke-linecap="round" opacity="0.5"/></svg>' },
      { name: 'Heart', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M32 56S8 41 8 22C8 14 14 8 22 8c5 0 8 3 10 6 2-3 5-6 10-6 8 0 14 6 14 14 0 19-24 34-24 34z" fill="#F43F5E" stroke="#BE123C" stroke-width="2.5" stroke-linejoin="round"/></svg>' },
      { name: 'Flag', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M14 8v50" stroke="#475569" stroke-width="4" stroke-linecap="round"/><path d="M16 10h36l-8 12 8 12H16z" fill="#0D9488" stroke="#0F766E" stroke-width="2.5" stroke-linejoin="round"/></svg>' },
      { name: 'Clock', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="26" fill="#EFF6FF" stroke="#3B6EF5" stroke-width="4"/><path d="M32 16v17l12 7" fill="none" stroke="#1E293B" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>' },
      { name: 'Target', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="26" fill="#EF4444"/><circle cx="32" cy="32" r="18" fill="#fff"/><circle cx="32" cy="32" r="10" fill="#EF4444"/><circle cx="32" cy="32" r="4" fill="#fff"/></svg>' },
      { name: 'Fire', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M34 6c2 12-6 16-4 24 4-4 8-8 8-14 8 8 12 16 12 24a18 18 0 1 1-36 0c0-14 10-22 20-34z" fill="#F97316"/><path d="M32 54a10 10 0 0 0 10-10c0-5-3-9-8-14-1 5-4 8-6 10a10 10 0 0 0 4 14z" fill="#FDE047"/></svg>' },
      { name: 'Trophy', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M18 10h28v16a14 14 0 0 1-28 0z" fill="#FBBF24" stroke="#B45309" stroke-width="2.5"/><path d="M18 16H9a7 7 0 0 0 7 9M46 16h9a7 7 0 0 1-7 9" fill="none" stroke="#B45309" stroke-width="3"/><rect x="28" y="40" width="8" height="10" fill="#B45309"/><rect x="20" y="50" width="24" height="6" rx="3" fill="#D97706"/></svg>' }
    ]
  },
  {
    id: 'arrows',
    label: 'Callouts',
    stickers: [
      { name: 'Arrow Right', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 48"><path d="M6 16h54V6l30 18-30 18V32H6z" fill="#3B6EF5"/></svg>' },
      { name: 'Arrow Left', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 48"><path d="M90 16H36V6L6 24l30 18V32h54z" fill="#8B5CF6"/></svg>' },
      { name: 'Speech Bubble', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 72"><path d="M12 8h72a8 8 0 0 1 8 8v34a8 8 0 0 1-8 8H36L16 68V58h-4a8 8 0 0 1-8-8V16a8 8 0 0 1 8-8z" fill="#FFFFFF" stroke="#3B6EF5" stroke-width="4" stroke-linejoin="round"/></svg>' },
      { name: 'Highlight Tape', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 36"><rect x="2" y="4" width="116" height="28" rx="4" fill="#FDE047" opacity="0.65"/></svg>' },
      { name: 'Tape Mint', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 36"><rect x="2" y="4" width="116" height="28" rx="4" fill="#6EE7B7" opacity="0.6"/></svg>' },
      { name: 'Tape Pink', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 36"><rect x="2" y="4" width="116" height="28" rx="4" fill="#F9A8D4" opacity="0.6"/></svg>' },
      { name: 'Plus', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="26" fill="#0D9488"/><path d="M32 18v28M18 32h28" stroke="#fff" stroke-width="6" stroke-linecap="round"/></svg>' },
      { name: 'Minus', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="26" fill="#64748B"/><path d="M18 32h28" stroke="#fff" stroke-width="6" stroke-linecap="round"/></svg>' },
      { name: 'Bracket', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 120"><path d="M32 8H18v44L6 60l12 8v44h14" fill="none" stroke="#3B6EF5" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>' },
      { name: 'Divider', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 24"><path d="M4 12h44M72 12h44" stroke="#94A3B8" stroke-width="3" stroke-linecap="round"/><circle cx="60" cy="12" r="5" fill="#3B6EF5"/></svg>' }
    ]
  }
];

