/// <reference types="vite/client" />

// Identidade do build, injetada por `define` em vite.config.ts (ver src/lib/versao.ts).
declare const __APP_VERSION__: string;
declare const __APP_COMMIT__: string | null;
declare const __APP_BUILD_DATE__: string;
declare const __APP_DIRTY__: boolean;
