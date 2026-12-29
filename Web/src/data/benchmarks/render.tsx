import '../../index.css';
import '../../visual/shared.css';
import '../../global';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import Home from '@layouts/core/Home';
import Timeline, { type TimelineData } from '@layouts/core/Timeline';
import type { RegistryWithDetails } from '@models';
import type { Reference } from './derived';
import type { Measure } from './measure';
import type { Services } from './scenarios';

/** Renderiza os layouts reais com dados sintéticos. Inclui React + layout forçado, não a pintura. */
function mount(element: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  flushSync(() => root.render(<MemoryRouter>{element}</MemoryRouter>));
  container.getBoundingClientRect();
  return () => { root.unmount(); container.remove(); };
}

/** Mesmo agrupamento de Timeline.model.tsx. */
function group(items: RegistryWithDetails[]): TimelineData {
  const result: TimelineData = {};
  for (const { registry, category, sourceName } of items) {
    const key = registry.date.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
    (result[key] ??= []).push({
      id: registry.id, title: registry.description, category: category?.name || 'Sem categoria', amount: registry.value,
      date: registry.date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
      type: registry.value >= 0 ? 'income' : 'expense', account: sourceName, isPaid: registry.paid,
      transactionType: 'debit', tags: registry.tags || [],
    });
  }
  return result;
}

const noop = () => {};
const timelineModel = (timelineData: TimelineData): any => ({
  texts: { ...Lang.timeline, filtersAccountLabel: Lang.registry.account }, locale: 'pt-BR', navigate: noop, isCompact: false,
  monthLabel: '', monthRange: '', timelineData, summary: { income: 1, expense: 1, balance: 0 }, searchText: '',
  isFilterModalOpen: false, closeFilters: noop, accountOptions: [], categoryOptions: [], tagOptions: [],
});

export async function benchRender(measure: Measure, n: number, services: Services, reference: Reference) {
  const render = async (name: string, runs: number, element: React.ReactElement, note?: string) => {
    let unmount = noop;
    await measure(n, 'render', name, runs, () => { unmount(); unmount = mount(element); }, note);
    unmount();
  };

  await render('Home com 8 contas e 3 cartões', 5, <Home model={{
    userName: 'Teste', navigate: noop, toAccountTimeline: noop, toCreditCardInvoice: noop,
    accounts: reference.accounts.map(({ id, name }) => ({ id, name, bank: name, balance: 100 })),
    creditCards: reference.cards.map(({ id, name }) => ({ id, name, brand: 'visa', invoice: 10, invoiceName: '202401' })),
    totalInvoices: 30, totalBalance: 800, openAccordions: ['accounts', 'credit-cards'], handleAccordionChange: () => noop,
  }} />);

  const month = services.timeline.getAccountItems({ period: services.timeline.period.getPeriodForDate(new Date()) });
  const monthData = await measure(n, 'timeline', 'mês atual: agrupar e formatar datas', 5, () => group(month), `${month.length} itens`);
  await render('Timeline do mês atual', 5, <Timeline model={timelineModel(monthData)} />, `${month.length} itens`);

  const found = services.timeline.getAccountItems({ search: 'padaria central' });
  const foundData = await measure(n, 'busca', 'resultado: agrupar e formatar datas', 1, () => group(found), `${found.length} itens`);
  await render('resultado da busca, sem virtualização', 1, <Timeline model={timelineModel(foundData)} />, `${found.length} itens`);
}
