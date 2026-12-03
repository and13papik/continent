import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Target } from 'lucide-react';
import type { AppState } from '../types';
import { confirmMonthSetup, periodPlans, plannedModels, saveMonthlyPlan } from '../monthSetup';

export default function MonthlyPlans({ state, updateState }: { state: AppState; updateState: (updater: (prev: AppState) => AppState) => boolean | void }) {
  const navigate = useNavigate();
  const period = state.accountingPeriods.find(item => item.id === state.selectedPeriodId);
  if (!period) return null;
  const plans = periodPlans(state, period);
  return <section id="monthly-plans" className="ct-card ct-month-plans" aria-labelledby="monthly-plans-title">
    <h2 id="monthly-plans-title" className="text-lg font-bold flex items-center gap-2"><Target size={18} />Месячные планы · {period.label}</h2>
    <p className="ct-muted text-sm mt-2">Введите цель и нажмите Enter или перейдите к следующему полю. Анкета автоматически появится в Total Table с целями по сменам.</p>
    {period.status === 'closed' && <p className="ct-muted text-sm mt-2">Месяц закрыт. Планы доступны только для просмотра.</p>}
    <div className="max-h-[400px] overflow-y-auto mt-3">
      {(period.models ?? state.models).map((model, index) => <div key={model} className="ct-month-plan-row">
        <label htmlFor={`monthly-plan-${index}`}>{model}<small>{(state.inactiveModels || []).includes(model) ? 'Скрыта в Total Table · сначала восстановите анкету' : plans[model] > 0 ? 'План задан · в Total Table автоматически' : 'План не задан'}</small></label>
        <div className="flex items-center gap-2"><input key={`${period.id}:${model}:${plans[model] ?? ''}`} id={`monthly-plan-${index}`} aria-label={`Месячный план: ${model}`} type="number" min="0" step="any" placeholder="Не задан" disabled={period.status === 'closed'} defaultValue={plans[model] ?? ''}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }}
          onBlur={event => {
            if (!event.currentTarget.checkValidity()) { event.currentTarget.reportValidity(); return; }
            const value = event.currentTarget.value === '' ? null : Number(event.currentTarget.value);
            if (updateState(prev => saveMonthlyPlan(prev, period.id, model, value)) === false) event.currentTarget.value = String(plans[model] ?? '');
          }} /><span className="ct-muted">$</span></div>
      </div>)}
    </div>
    <div className="ct-month-step-actions mt-4"><Link className="ct-button" to="/total-table">Открыть Total Table</Link>
    {period.setup && period.status === 'open' && !period.setup.rosterReviewedAt && <button className="ct-button ct-button-primary" disabled={!plannedModels(state, period).length} onClick={() => {
      if (updateState(prev => confirmMonthSetup(prev, period.id, 'plans')) !== false) navigate('/roster');
    }}>Планы готовы — проверить состав</button>}</div>
  </section>;
}
