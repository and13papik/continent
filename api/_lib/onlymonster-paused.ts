import { json } from './auth.js';

// Enforce the pause in handlers: filesystem functions can take precedence over rewrites.
export default function onlyMonsterPaused(_req: unknown, res: any) {
  res.setHeader('Cache-Control', 'no-store');
  return json(res, 503, {
    success: false,
    paused: true,
    code: 'ONLYMONSTER_MANUAL_REPORTS_ONLY',
    error: 'Доступна только метрика операторов по сменам. LIVE и AI-разборы отключены.',
  });
}
