import { Resvg } from '@resvg/resvg-js';
import { join } from 'node:path';
import { rosterShifts, rosterSnapshot } from '../../rosterSnapshot.js';
import { rosterTraineeLabel } from '../../rosterRules.js';
import type { AppState } from '../../types.js';

const escape = (s: string) => s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!));
export function rosterSvg(state: AppState, periodId: string) {
  const snapshot = rosterSnapshot(state,periodId);
  if (snapshot.rows.length > 100) throw new Error('Состав слишком большой для одного снимка');
  const width=1400, height=180+snapshot.rows.length*74;
  const text=(x:number,y:number,value:string,size=17,color='#273343') => `<text x="${x}" y="${y}" font-size="${size}" fill="${color}">${escape(value)}</text>`;
  let svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#f7f6f2"/><g font-family="Noto Sans">`;
  svg+=text(26,42,`Continental · Состав · ${snapshot.label}`,25);
  svg+=text(26,71,'Время Киева · актуальные сохранённые назначения',14,'#667085');
  svg+=text(30,119,'Анкета');
  rosterShifts.forEach((s,i)=>{svg+=`<rect x="${270+i*277}" y="90" width="267" height="55" rx="12" fill="${['#fff0d6','#e1f3fc','#ebe6fc','#e3e7f0'][i]}"/>`;svg+=text(284+i*277,113,s.label,16)+text(284+i*277,134,s.time,13);});
  const labels:Record<string,string>={good:'Хороший',average:'Средний',bad:'Плохой',deadline:'Дедлайн',replace:'Заменить'};
  snapshot.rows.forEach((row,index)=>{
    const y=154+index*74;
    svg+=`<rect x="18" y="${y}" width="1364" height="66" rx="12" fill="${row.group===0?'#fff5dc':row.group===2?'#eeedf0':'#fff'}"/>`;
    svg+=text(30,y+36,row.model.slice(0,23),18);
    row.cells.forEach((cell,i)=>{
      const gap=!cell.operator || cell.operator==='ДЫРКА';
      const operatorLabel = gap ? 'Нужен оператор' : cell.operator==='СТАЖЕР' ? 'Выбрать имя' : cell.operator.slice(0,25);
      svg+=text(284+i*277,y+27,operatorLabel,16,gap?'#be3152':'#273343');
      const detail=[cell.trainee?rosterTraineeLabel(cell.days):'',labels[cell.status] || ''].filter(Boolean).join(' · ');
      svg+=text(284+i*277,y+49,detail,12,cell.status==='replace'?'#be3152':'#7963cc');
    });
  });
  return svg+'</g></svg>';
}
export function renderRoster(state: AppState, periodId: string): Buffer {
  const font = join(process.cwd(),'assets/fonts/NotoSans.ttf');
  return new Resvg(rosterSvg(state,periodId),{font:{fontFiles:[font],loadSystemFonts:false,defaultFontFamily:'Noto Sans'}}).render().asPng();
}
