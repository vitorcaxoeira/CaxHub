// Suporta só os dois formatos usados pelos jobs de sync: "minuto hora * * *" (horário fixo diário) e "m1,m2,... * * * *" (nos
// minutos listados de toda hora, ex.: consultores-sync). Se algum dia um job precisar de outra forma de expressão, trocar por uma
// lib de parsing (ex: cron-parser) em vez de continuar estendendo isto.
export function proximaExecucao(cronExpr: string, agora: Date = new Date()): Date {
  const [minStr, hourStr] = cronExpr.split(" ");
  if (hourStr === "*") {
    const minutos = minStr.split(",").map(Number).sort((a, b) => a - b);
    // Nesta hora ou, se todos já passaram, na primeira marca da hora seguinte.
    for (const horas of [0, 1]) {
      for (const minuto of minutos) {
        const candidata = new Date(agora.getTime() + horas * 3_600_000);
        candidata.setMinutes(minuto, 0, 0);
        if (candidata.getTime() > agora.getTime()) return candidata;
      }
    }
  }
  const min = Number(minStr);
  const hour = Number(hourStr);
  const proxima = new Date(agora);
  proxima.setHours(hour, min, 0, 0);
  if (proxima.getTime() <= agora.getTime()) {
    proxima.setDate(proxima.getDate() + 1);
  }
  return proxima;
}
