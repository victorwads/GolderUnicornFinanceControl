/**
 * Synthetic Portuguese finance set used to compare embedding models.
 * No real user data. Small and hand-written: good for spotting large gaps
 * between models, not for claiming small ones.
 */
export interface BenchDocument {
  id: string;
  description: string;
  category: string;
}

export interface BenchQuery {
  /** lexical: shares words; semantic: shares meaning only; noisy: typos or slang. */
  kind: 'lexical' | 'semantic' | 'noisy';
  query: string;
  relevant: string[];
}

const rows: [id: string, description: string, category: string][] = [
  ['food1', 'IFOOD *BURGER KING', 'Alimentação'],
  ['food2', 'Ifd*Pizzaria Bella Napoli', 'Alimentação'],
  ['food3', 'Padaria Pão Quente', 'Alimentação'],
  ['food4', 'Churrascaria Boi na Brasa', 'Alimentação'],
  ['food5', 'Rappi sushi sexta', 'Alimentação'],
  ['market1', 'Supermercado Pão de Açúcar', 'Mercado'],
  ['market2', 'CARREFOUR HIPER SP', 'Mercado'],
  ['market3', 'Hortifruti da esquina', 'Mercado'],
  ['market4', 'Assaí Atacadista compra do mês', 'Mercado'],
  ['ride1', 'UBER *TRIP', 'Transporte'],
  ['ride2', '99app corrida aeroporto', 'Transporte'],
  ['fuel1', 'Posto Ipiranga gasolina', 'Transporte'],
  ['fuel2', 'AUTO POSTO SHELL ETANOL', 'Transporte'],
  ['toll1', 'Sem Parar pedágio', 'Transporte'],
  ['metro1', 'Recarga Bilhete Único', 'Transporte'],
  ['car1', 'Oficina do Zé troca de óleo', 'Transporte'],
  ['stream1', 'NETFLIX.COM', 'Assinaturas'],
  ['stream2', 'Spotify Premium família', 'Assinaturas'],
  ['stream3', 'Amazon Prime Video', 'Assinaturas'],
  ['cloud1', 'Google One 200GB', 'Assinaturas'],
  ['power1', 'ENEL Distribuição São Paulo', 'Moradia'],
  ['water1', 'SABESP fatura', 'Moradia'],
  ['rent1', 'Aluguel apartamento', 'Moradia'],
  ['condo1', 'Taxa condominial Edifício Aurora', 'Moradia'],
  ['net1', 'Vivo Fibra 500 mega', 'Moradia'],
  ['gas1', 'Comgás', 'Moradia'],
  ['phone1', 'TIM Controle celular', 'Telefone'],
  ['pharm1', 'DROGASIL 1234', 'Saúde'],
  ['pharm2', 'Droga Raia remédio pressão', 'Saúde'],
  ['health1', 'Unimed mensalidade', 'Saúde'],
  ['health2', 'Consulta Dr. Paulo dermatologista', 'Saúde'],
  ['dent1', 'Odonto Sorriso limpeza', 'Saúde'],
  ['gym1', 'SMART FIT', 'Saúde'],
  ['pet1', 'Petz ração golden', 'Pets'],
  ['pet2', 'Clínica veterinária vacina do Rex', 'Pets'],
  ['edu1', 'Alura cursos online', 'Educação'],
  ['edu2', 'Mensalidade Colégio Santa Maria', 'Educação'],
  ['edu3', 'Livraria Cultura', 'Educação'],
  ['salary1', 'Pagamento salário ACME LTDA', 'Renda'],
  ['salary2', 'Décimo terceiro primeira parcela', 'Renda'],
  ['free1', 'PIX recebido projeto site cliente', 'Renda'],
  ['yield1', 'Rendimento CDB Nubank', 'Investimentos'],
  ['invest1', 'Aplicação Tesouro Direto', 'Investimentos'],
  ['travel1', 'LATAM Airlines passagem', 'Viagem'],
  ['travel2', 'Airbnb Florianópolis', 'Viagem'],
  ['travel3', 'Booking hotel Gramado', 'Viagem'],
  ['tax1', 'IPVA 2026 parcela 1', 'Impostos'],
  ['tax2', 'DARF imposto de renda', 'Impostos'],
  ['tax3', 'IPTU prefeitura', 'Impostos'],
  ['fee1', 'Tarifa manutenção conta corrente', 'Tarifas bancárias'],
  ['fee2', 'IOF compra internacional', 'Tarifas bancárias'],
  ['fee3', 'Juros rotativo cartão de crédito', 'Tarifas bancárias'],
  ['cloth1', 'RENNER camisa', 'Vestuário'],
  ['cloth2', 'Netshoes tênis corrida', 'Vestuário'],
  ['fun1', 'Cinemark ingresso', 'Lazer'],
  ['fun2', 'Steam jogos', 'Lazer'],
  ['fun3', 'Ingresso show Coldplay', 'Lazer'],
  ['gift1', 'Presente aniversário da mãe', 'Presentes'],
  ['donate1', 'Doação Médicos Sem Fronteiras', 'Doações'],
  ['barber1', 'Barbearia do João', 'Cuidados pessoais'],
];

export const benchDocuments: BenchDocument[] = rows.map(([id, description, category]) => ({ id, description, category }));

export const benchQueries: BenchQuery[] = [
  { kind: 'lexical', query: 'uber', relevant: ['ride1'] },
  { kind: 'lexical', query: 'gasolina', relevant: ['fuel1', 'fuel2'] },
  { kind: 'lexical', query: 'netflix', relevant: ['stream1'] },
  { kind: 'lexical', query: 'aluguel', relevant: ['rent1'] },
  { kind: 'lexical', query: 'salário', relevant: ['salary1', 'salary2'] },
  { kind: 'lexical', query: 'mensalidade do colégio', relevant: ['edu2'] },
  { kind: 'lexical', query: 'compra do mês no atacadista', relevant: ['market4'] },
  { kind: 'lexical', query: 'tesouro direto', relevant: ['invest1'] },
  { kind: 'semantic', query: 'conta de luz', relevant: ['power1'] },
  { kind: 'semantic', query: 'conta de água', relevant: ['water1'] },
  { kind: 'semantic', query: 'internet de casa', relevant: ['net1'] },
  { kind: 'semantic', query: 'comida por aplicativo', relevant: ['food1', 'food2', 'food5'] },
  { kind: 'semantic', query: 'corrida de carro por aplicativo', relevant: ['ride1', 'ride2'] },
  { kind: 'semantic', query: 'abastecer o carro', relevant: ['fuel1', 'fuel2'] },
  { kind: 'semantic', query: 'farmácia', relevant: ['pharm1', 'pharm2'] },
  { kind: 'semantic', query: 'plano de saúde', relevant: ['health1'] },
  { kind: 'semantic', query: 'academia de ginástica', relevant: ['gym1'] },
  { kind: 'semantic', query: 'gastos com o cachorro', relevant: ['pet1', 'pet2'] },
  { kind: 'semantic', query: 'serviços de streaming', relevant: ['stream1', 'stream2', 'stream3'] },
  { kind: 'semantic', query: 'avião e hospedagem das férias', relevant: ['travel1', 'travel2', 'travel3'] },
  { kind: 'semantic', query: 'imposto do carro', relevant: ['tax1'] },
  { kind: 'semantic', query: 'corte de cabelo', relevant: ['barber1'] },
  { kind: 'semantic', query: 'dentista', relevant: ['dent1'] },
  { kind: 'semantic', query: 'quanto o banco me cobrou de taxas', relevant: ['fee1', 'fee2', 'fee3'] },
  { kind: 'semantic', query: 'dinheiro que entrou de freelance', relevant: ['free1'] },
  { kind: 'semantic', query: 'jogos de videogame', relevant: ['fun2'] },
  { kind: 'semantic', query: 'armazenamento na nuvem', relevant: ['cloud1'] },
  { kind: 'semantic', query: 'manutenção do veículo', relevant: ['car1'] },
  { kind: 'semantic', query: 'compras de supermercado', relevant: ['market1', 'market2', 'market3', 'market4'] },
  { kind: 'semantic', query: 'roupas e calçados', relevant: ['cloth1', 'cloth2'] },
  { kind: 'semantic', query: 'transporte público', relevant: ['metro1'] },
  { kind: 'semantic', query: 'ajuda a instituições de caridade', relevant: ['donate1'] },
  { kind: 'noisy', query: 'super mercado pao de acucar', relevant: ['market1'] },
  { kind: 'noisy', query: 'spotfy', relevant: ['stream2'] },
  { kind: 'noisy', query: 'condominio', relevant: ['condo1'] },
  { kind: 'noisy', query: 'remedio', relevant: ['pharm2', 'pharm1'] },
  { kind: 'noisy', query: 'passajem aerea', relevant: ['travel1'] },
  { kind: 'noisy', query: 'facul e cursinho online', relevant: ['edu1'] },
  { kind: 'noisy', query: 'rolê no cinema', relevant: ['fun1'] },
  { kind: 'noisy', query: 'grana do trampo', relevant: ['salary1', 'salary2', 'free1'] },
];

/** Nothing in the set answers these; used to look at score separation. */
export const benchNegativeQueries = [
  'previsão do tempo amanhã',
  'receita de bolo de cenoura',
  'quem descobriu o Brasil',
  'traduzir texto para alemão',
];

export interface RetrievalMetrics {
  recallAt5: number;
  mrrAt10: number;
  ndcgAt10: number;
}

export function measureRanking(rankings: { ids: string[]; relevant: string[] }[]): RetrievalMetrics {
  let recall = 0;
  let mrr = 0;
  let ndcg = 0;
  for (const { ids, relevant } of rankings) {
    const wanted = new Set(relevant);
    const top = ids.slice(0, 10);
    recall += top.slice(0, 5).filter((id) => wanted.has(id)).length / wanted.size;
    const first = top.findIndex((id) => wanted.has(id));
    if (first >= 0) mrr += 1 / (first + 1);
    const gain = top.reduce((sum, id, rank) => sum + (wanted.has(id) ? 1 / Math.log2(rank + 2) : 0), 0);
    let ideal = 0;
    for (let rank = 0; rank < Math.min(wanted.size, 10); rank += 1) ideal += 1 / Math.log2(rank + 2);
    ndcg += gain / ideal;
  }
  const total = rankings.length || 1;
  return { recallAt5: recall / total, mrrAt10: mrr / total, ndcgAt10: ndcg / total };
}
