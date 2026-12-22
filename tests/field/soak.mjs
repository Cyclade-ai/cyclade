/** One browser and model for the entire run. No wake lock, catch-up bursts or indefinite retries. */
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export async function runSoak(folder, wave, durationMs = 72 * 3600000, periodMs = 600000) {
  if (!folder) throw Error('Specify a new output directory after --soak');
  mkdirSync(folder, {mode:0o700});
  const start = Date.now(), end = start+durationMs;
  const stamp = t => new Date(t).toISOString();
  const status = join(folder,'suivi.md');
  let previous = start, completed = 0, passed = 0, missed = 0, maxGap = 0;
  let latest = null;
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  function write(state) {
    const lines = [
      '# Cyclade — endurance Django Admin', '',
      '**'+state+'**', '',
      'Début UTC '+stamp(start)+'  ',
      'Fin prévue UTC '+stamp(end)+'  ',
      'Dernière mise à jour UTC '+stamp(Date.now()), '',
      'Vagues exécutées '+completed+'  ',
      'Parcours réussis '+passed+'  ',
      'Créneaux manqués '+missed+'  ',
      'Intervalle maximal entre départs (s) '+Math.round(maxGap/1000),'',
      'Deux comptes par vague sur le même navigateur et le même moteur. Un point toutes les '+(periodMs/60000)+' minutes.',
      'Un suivi sans mise à jour pendant plus de deux intervalles peut indiquer une mise en veille ou un arrêt.',
      'Les mesures détaillées sont conservées dans mesures.jsonl.',
    ];
    if (latest) lines.push('', 'Dernière vague, p95 par action '+latest.actionP95+' ms, RSS cumulé en fin de vague '+latest.idleRSS+' Mio.');
    writeFileSync(status+'.tmp',lines.join('\n')+'\n');
    renameSync(status+'.tmp',status);
  }
  process.once('SIGINT',interrupt);
  process.once('SIGTERM',interrupt);
  let next = start;
  try {
    write('Démarrage');
    while (!stop.signal.aborted) {
      // Poll wall time after waking from sleep, without forcing a laptop to stay awake.
      while (Date.now() < next && !stop.signal.aborted) {
        await sleep(Math.min(30000,Math.max(1,next-Date.now())),undefined,{signal:stop.signal})
          .catch(e=>{ if (e.name!=='AbortError') throw e; });
      }
      if (stop.signal.aborted) break;
      const now = Date.now();
      if (now >= end) {
        missed += Math.max(0, Math.ceil((end-next)/periodMs));
        break;
      }
      const skipped = Math.max(0,Math.floor((now-next)/periodMs));
      missed += skipped;
      maxGap = Math.max(maxGap,now-previous);
      previous = now;
      next = Math.min(end,next+(skipped+1)*periodMs);
      const watchdog = setTimeout(()=>{
        write('Interrompu — vague bloquée');
        process.exit(1);
      },120000);
      try { latest = await wave(); } finally { clearTimeout(watchdog); }
      completed++;
      passed += latest.passed;
      appendFileSync(join(folder,'mesures.jsonl'),JSON.stringify({start:stamp(now),...latest})+'\n');
      if (latest.passed !== latest.count || latest.leftoverDirectories || latest.openPages ||
          latest.idleRSS > 4096 || latest.peakRSS > 6144) {
        throw Error('Soak stopped at a failed check or memory limit');
      }
      write('En cours');
    }
    write(stop.signal.aborted ? 'Interrompu' : missed ? 'Terminé avec des créneaux manqués' : 'Terminé');
  } catch (e) {
    write('Interrompu — contrôle en échec');
    throw e;
  } finally {
    process.off('SIGINT',interrupt);
    process.off('SIGTERM',interrupt);
  }
}
