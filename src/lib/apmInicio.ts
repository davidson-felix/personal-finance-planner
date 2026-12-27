// Primeiro import de `main.tsx`: módulos ES avaliam na ordem dos imports, então
// esta marca registra o instante em que o JS do app começou a rodar — antes de
// React, router e o resto do bundle serem avaliados. Sem dependências de
// propósito (importar `apm.ts` aqui puxaria o IPC para antes da marca).
performance.mark("apm:js-inicio");
