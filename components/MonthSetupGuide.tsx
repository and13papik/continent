import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Check, ArrowRight, Target, Table2, UsersRound } from 'lucide-react';
import type { AppState } from '../types';
import { confirmMonthSetup, plannedModels } from '../monthSetup';
import './MonthSetupGuide.css';

export default function MonthSetupGuide({ state, updateState }: { state: AppState; updateState: (updater: (prev: AppState) => AppState) => boolean | void }) {
  const { pathname } = useLocation();
  const period = state.accountingPeriods.find(item => item.id === state.selectedPeriodId);
  if (!period?.setup || period.status !== 'open') return null;
  const planned = plannedModels(state, period);
  const activeCount = (period.models ?? state.models).filter(name => !(state.inactiveModels || []).includes(name)).length;
  const plansDone = !!period.setup.plansConfirmedAt && planned.length > 0;
  const done = plansDone && !!period.setup.rosterReviewedAt;
  if (done) return pathname === '/settings' ? <div className="ct-month-ready" role="status"><Check size={17} />Подготовка месяца «{period.label}» завершена</div> : null;
  return <section className="ct-month-setup" aria-labelledby="month-setup-title">
    <header><div><h2 id="month-setup-title">Подготовка месяца <span>{period.label}</span></h2><p>Заполните планы и проверьте состав перед началом работы.</p></div><span className="ct-month-progress">{plansDone ? '2' : planned.length ? '1' : '0'} / 3</span></header>
    <ol>
      <li className={plansDone ? 'is-done' : 'is-current'}><span className="ct-month-step-icon">{plansDone ? <Check size={18} /> : <Target size={18} />}</span><div><h3>1. Планы анкет</h3><p>Необходимо указать цели в настройках. С планом: {planned.length} из {activeCount}.</p><div className="ct-month-step-actions"><Link to="/settings?section=monthly-plans">{plansDone ? 'Изменить планы' : 'Заполнить планы'}<ArrowRight size={14} /></Link>{pathname === '/settings' && !plansDone && <button className="ct-button" disabled={!planned.length} onClick={() => updateState(prev => confirmMonthSetup(prev, period.id, 'plans'))}>Планы готовы</button>}</div>{!plansDone && <small>Анкеты без положительного плана не добавляются автоматически.</small>}</div></li>
      <li className={planned.length ? 'is-done' : ''}><span className="ct-month-step-icon">{planned.length ? <Check size={18} /> : <Table2 size={18} />}</span><div><h3>2. Total Table — автоматически</h3><p>Анкеты с планом появятся в таблице с целями по сменам. Вручную добавлять не нужно.</p><Link to="/total-table">Открыть таблицу<ArrowRight size={14} /></Link></div></li>
      <li className={plansDone ? 'is-current' : ''}><span className="ct-month-step-icon"><UsersRound size={18} /></span><div><h3>3. Проверка состава</h3><p>Состав перенесён из прошлого месяца. Проверьте назначения, свободные смены и замены.</p><div className="ct-month-step-actions"><Link to="/roster">Проверить состав<ArrowRight size={14} /></Link>{pathname === '/roster' && <button className="ct-button ct-button-primary" disabled={!plansDone} onClick={() => updateState(prev => confirmMonthSetup(prev, period.id, 'roster'))}>Состав проверен</button>}</div>{pathname === '/roster' && !plansDone && <small>Сначала подтвердите планы в настройках.</small>}</div></li>
    </ol>
  </section>;
}
