// src/components/ai/aiKnowledge.ts
// Verified knowledge fallback, categorized suggested questions, quick actions,
// and viewport-clamped launcher positioning helpers for Beyond AI.

export interface SuggestedCategory {
  id: string;
  label: string;
  questions: string[];
}

export interface QuickActionItem {
  id: string;
  label: string;
  actionType: string;
  href?: string;
}

export interface LauncherPosition {
  x: number;
  y: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export const LAUNCHER_SIZE = 56;
export const LAUNCHER_MARGIN = 16;
export const LAUNCHER_STORAGE_KEY = 'beyond_ai_launcher_pos_v1';
export const CHAT_HISTORY_STORAGE_KEY = 'beyond_ai_messages_v1';

export const POPULAR_QUESTIONS: string[] = [
  'Who is Sridhar?',
  'Explain Beyond the Circuit.',
  'What are his web development skills?',
  'Why is he interested in VLSI?',
  'Is Sridhar looking for internships?',
  'Show me his resume.',
];

export const SUGGESTED_QUESTION_CATEGORIES: SuggestedCategory[] = [
  {
    id: 'about',
    label: 'About Sridhar',
    questions: [
      'Who is Sridhar?',
      'Tell me about his engineering journey.',
      'What makes his profile unique?',
      'What are his current learning goals?',
    ],
  },
  {
    id: 'education',
    label: 'Education',
    questions: [
      'What is his ECE background?',
      'Which college does he study at?',
      'What subjects interest him?',
      'How does he combine electronics and software?',
    ],
  },
  {
    id: 'skills',
    label: 'Technical Skills',
    questions: [
      'What programming languages does he know?',
      'What are his web development skills?',
      'What are his hardware and digital electronics skills?',
      'What is his experience with C, C++, Python and JavaScript?',
      'What tools does he use for development?',
    ],
  },
  {
    id: 'projects',
    label: 'Projects',
    questions: [
      'Explain Beyond the Circuit.',
      "Tell me about Elder's Veil.",
      'What is his most interesting project?',
      'What real-world problems does he solve?',
      'Which technologies were used in his projects?',
      'Show me his GitHub projects.',
    ],
  },
  {
    id: 'ece',
    label: 'ECE & VLSI',
    questions: [
      'Why is he interested in VLSI?',
      'What does he know about digital electronics?',
      'What VLSI certifications has he completed?',
      'What are his electronics project interests?',
      'What hardware and software projects has he explored?',
    ],
  },
  {
    id: 'certifications',
    label: 'Certifications',
    questions: [
      'What certifications has he completed?',
      'Tell me about his VLSI certification.',
      'What technical internships has he completed?',
    ],
  },
  {
    id: 'career',
    label: 'Career & Internships',
    questions: [
      'Is Sridhar looking for internships?',
      'What internship roles interest him?',
      'Is he interested in ECE and web development?',
      'What can he contribute to a technical team?',
      'What are his career goals?',
    ],
  },
  {
    id: 'contact',
    label: 'Contact & Resume',
    questions: [
      'How can I contact Sridhar?',
      'Show me his resume.',
      'Where can I find his GitHub?',
      'How can I connect with him professionally?',
    ],
  },
];

export const QUICK_ACTIONS: QuickActionItem[] = [
  { id: 'view-resume', label: 'View Resume', actionType: 'resume' },
  { id: 'download-resume', label: 'Download Resume', actionType: 'download_resume' },
  { id: 'explore-projects', label: 'Explore Projects', actionType: 'projects' },
  { id: 'view-github', label: 'View GitHub', actionType: 'github', href: 'https://github.com/sridharvpr7' },
  { id: 'contact-sridhar', label: 'Contact Sridhar', actionType: 'contact' },
];

export function getDefaultLauncherPosition(
  viewport: ViewportSize,
  size: number = LAUNCHER_SIZE,
  margin: number = LAUNCHER_MARGIN
): LauncherPosition {
  return clampLauncherPosition(
    {
      x: viewport.width - size - margin - 8,
      y: viewport.height - size - margin - 8,
    },
    viewport,
    size,
    margin
  );
}

export function clampLauncherPosition(
  pos: LauncherPosition,
  viewport: ViewportSize,
  size: number = LAUNCHER_SIZE,
  margin: number = LAUNCHER_MARGIN
): LauncherPosition {
  const maxX = Math.max(margin, viewport.width - size - margin);
  const maxY = Math.max(margin, viewport.height - size - margin);
  return {
    x: Math.min(Math.max(margin, Math.round(pos.x)), maxX),
    y: Math.min(Math.max(margin, Math.round(pos.y)), maxY),
  };
}

/**
 * Client-side fallback knowledge engine in case `/api/ai/chat` is offline or unreachable.
 * Strictly factual and consistent with `api/ai/chat.ts`.
 */
export function getClientFallbackAnswer(q: string): string {
  const query = q.toLowerCase().trim();

  if (
    query.includes('cgpa') ||
    query.includes('gpa') ||
    query.includes('salary') ||
    query.includes('phone number') ||
    query.includes('marks')
  ) {
    return `That specific information is not published in Sridhar's public portfolio. You can reach out to him directly via email or the contact form for official inquiries.\n\n[action:contact:Contact Sridhar] [action:resume:View Resume]`;
  }

  if (query.includes('unique') || query.includes('journey') || query.includes('learning goal')) {
    return `Sridhar combines **Electronics & Communication Engineering** (digital logic, VLSI design flow, Verilog HDL, embedded protocols) with **Full-Stack Web Development** (React 19, TypeScript, Node.js, PostgreSQL). His learning goals center on RTL design & verification, CMOS/VLSI fundamentals, and scalable web architecture.\n\n[action:about:About Sridhar] [action:skills:View Skills]`;
  }

  if (query.includes('who is sridhar') || query.includes('who are you') || query.includes('about sridhar')) {
    return `**Sridhar Vpr** is a B.E. Electronics & Communication Engineering (ECE) student at **J.N.N. Institute of Engineering** (2025–2029) and a **Full-Stack Web Developer** in Tamil Nadu, India.\n\n[action:about:About Section] [action:skills:View Skills] [action:resume:View Resume]`;
  }

  if (query.includes('combine') || query.includes('subjects') || query.includes('education') || query.includes('college')) {
    return `Sridhar is pursuing a **B.E. in Electronics and Communication Engineering** at **J.N.N. Institute of Engineering**, Tamil Nadu, India (Expected 2029). His coursework spans Digital Electronics, VLSI Design, Verilog HDL, Computer Architecture, and Signals & Systems, which he pairs with web engineering to build interactive ECE tools.\n\n[action:about:View Education] [action:skills:View Skills]`;
  }

  if (query.includes('programming language') || query.includes('c++') || query.includes('python') || query.includes('javascript')) {
    return `Sridhar works with **TypeScript, JavaScript (ES6+), HTML5, CSS3, SQL** for web apps, **C, C++, Python** for systems and embedded coursework, and **Verilog HDL** for digital hardware RTL.\n\n[action:skills:View Skills] [action:github:View GitHub]`;
  }

  if (query.includes('tools')) {
    return `Sridhar's toolkit includes **VS Code, Git, GitHub, Vite, Vitest, Render**, plus **ModelSim** and **EDA Playground** for Verilog simulation.\n\n[action:skills:View Skills]`;
  }

  if (query.includes('beyond the circuit')) {
    return `**Beyond the Circuit** is Sridhar's completed personal engineering portfolio built with **React 19, TypeScript, Vite, Node.js, Neon PostgreSQL, Firebase, and Framer Motion**, featuring interactive ECE simulations, live visitor analytics, and this AI assistant.\n\n[action:projects:Explore Projects] [action:github:View GitHub]`;
  }

  if (query.includes('ece') || query.includes('hardware') || query.includes('vlsi') || query.includes('verilog') || query.includes('circuit') || query.includes('digital electronics')) {
    return `In hardware engineering, Sridhar focuses on:\n• **Digital Electronics:** Logic gates, adders, multiplexers, decoders, flip-flops, FSMs\n• **VLSI Design Flow:** Spec → RTL (Verilog HDL) → Verification → Synthesis → Physical Design\n• **Embedded Protocols:** UART, SPI, I2C\n\n[action:skills:View Skills] [action:certifications:View Certifications]`;
  }

  if (query.includes("elder's veil") || query.includes('elders veil') || query.includes('comic') || query.includes('manga')) {
    return `**Elder's Veil** is a completed full-stack comic and manga reading platform built with **JavaScript, Node.js, Express.js, and PostgreSQL**, featuring email OTP authentication, creator review workflows, and an admin dashboard.\n\n[action:projects:Explore Projects] [action:github:View GitHub]`;
  }

  if (query.includes('convet') || query.includes('pulse') || query.includes('converter')) {
    return `**CONVET PULSE** is a web-based suite of 31 client-side tools across 7 suites (including Developer Studio and PDF Security Studio), built with React, TypeScript, Vite, Tailwind CSS, and Node.js.\n\n[action:projects:Explore Projects] [action:skills:View Skills]`;
  }

  if (query.includes('expensa') || query.includes('ledger')) {
    return `**Expensa** (repo: \`Ledger\`) is a personal expense and split-billing web application built with **React 19, TypeScript, Vite, Tailwind CSS, Supabase, and Vitest**.\n\n[action:projects:Explore Projects] [action:github:View GitHub]`;
  }

  if (query.includes('playgrid') || query.includes('kabaddi')) {
    return `**PlayGrid** is an offline-first sports tournament manager built with **React, TypeScript, Vite, IndexedDB, and Firebase Auth** — Kabaddi is implemented, with Cricket, Football, Volleyball, Basketball, and Badminton planned.\n\n[action:projects:Explore Projects] [action:github:View GitHub]`;
  }

  if (query.includes('github')) {
    return `You can inspect Sridhar's repositories on GitHub at **github.com/sridharvpr7**.\n\n[action:github:View GitHub] [action:projects:Explore Projects]`;
  }

  if (query.includes('project') || query.includes('built') || query.includes('real-world') || query.includes('technologies were used')) {
    return `Sridhar's key projects include:\n1. **Expensa** — Personal expense & split-billing app (React 19, TypeScript, Supabase)\n2. **PlayGrid** — Offline-first tournament manager (React, TypeScript, IndexedDB, Firebase Auth; Kabaddi implemented)\n3. **CONVET PULSE** — 31 client-side tools across 7 suites (React, TypeScript, Vite, Tailwind CSS)\n4. **Beyond the Circuit** — Engineering portfolio (React 19, TypeScript, Node.js, Neon PostgreSQL)\n5. **Portfolio Manager** — Manual investment tracker (Node.js, Express, SQLite)\n6. **Elder's Veil** — Comic & manga platform (Node.js, Express, PostgreSQL)\n\n[action:projects:Explore Projects] [action:github:View GitHub]`;
  }

  if (query.includes('skill') || query.includes('tech') || query.includes('stack') || query.includes('software') || query.includes('react')) {
    return `Sridhar's software stack:\n• **Frontend:** React 19, TypeScript, JavaScript (ES6+), HTML5, CSS3, Tailwind CSS, Framer Motion\n• **Backend:** Node.js, Express.js, REST APIs\n• **Databases:** PostgreSQL (Neon Serverless), Supabase, Firebase Auth, IndexedDB, SQLite\n• **Tools:** Git, GitHub, Render, Vite, Vitest\n\n[action:skills:View Skills]`;
  }

  if (query.includes('certificate') || query.includes('certification')) {
    return `Sridhar's verified certifications include **Infosys Springboard** (VLSI Digital Design & Verilog, Digital Electronics, IoT, JavaScript, CSS3, HTML5), **MongoDB Basics for Students**, and **Udemy GitHub Copilot**.\n\n[action:certifications:View Certifications]`;
  }

  if (query.includes('internship') || query.includes('experience') || query.includes('looking for') || query.includes('roles') || query.includes('contribute') || query.includes('career')) {
    return `Yes — Sridhar is open to **ECE/VLSI**, **Embedded Systems**, and **Frontend / Full-Stack Web Development** internships.\n\n**Internships & Offers (2026):**\n• **Codec Technologies Pvt. Ltd.** — Digital Electronics & VLSI Intern (Completed July 22 – Aug 20, 2026, AICTE & ICAC Approved)\n• **CodeAlpha** — Frontend Development Intern (Offer received July 2026)\n\n[action:experience:View Experience] [action:contact:Contact Sridhar]`;
  }

  if (query.includes('contact') || query.includes('connect') || query.includes('hire') || query.includes('email') || query.includes('reach')) {
    return `You can reach Sridhar directly:\n• **Email:** sridharvpr7@gmail.com\n• **GitHub:** https://github.com/sridharvpr7\n• **LinkedIn:** https://linkedin.com/in/sridhar-manivannan-468ba035b\n\n[action:contact:Contact Sridhar] [action:resume:View Resume]`;
  }

  if (query.includes('resume') || query.includes('cv')) {
    return `You can view Sridhar's interactive HTML resume at **/resume** or download the official PDF directly.\n\n[action:resume:View Resume] [action:download_resume:Download Resume]`;
  }

  return `**Sridhar Vpr** is an Electronics & Communication Engineering (ECE) student and Full-Stack Web Developer (*"Bridging the World of Circuits and Code"*).\n\n[action:skills:View Skills] [action:projects:Explore Projects] [action:resume:View Resume]`;
}
