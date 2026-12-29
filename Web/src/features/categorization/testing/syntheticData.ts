import type { CategorizedEntry, CategoryInfo, TransactionDirection } from '../domain/types';

/** SYNTHETIC. Written by hand to look like Brazilian statements; no real user data. */
export const syntheticCategories: CategoryInfo[] = [
  { id: 'c01', name: 'Alimentação' },
  { id: 'c02', name: 'Supermercado', parentId: 'c01' },
  { id: 'c03', name: 'Restaurantes e Bares', parentId: 'c01' },
  { id: 'c04', name: 'Moradia' },
  { id: 'c05', name: 'Aluguel', parentId: 'c04' },
  { id: 'c06', name: 'Contas da Casa', parentId: 'c04' },
  { id: 'c07', name: 'Manutenção', parentId: 'c04' },
  { id: 'c08', name: 'Transporte' },
  { id: 'c09', name: 'Carro' },
  { id: 'c10', name: 'Combustível', parentId: 'c09' },
  { id: 'c11', name: 'Manutenção', parentId: 'c09' },
  { id: 'c12', name: 'Saúde' },
  { id: 'c13', name: 'Farmácia', parentId: 'c12' },
  { id: 'c14', name: 'Academia', parentId: 'c12' },
  { id: 'c15', name: 'Lazer' },
  { id: 'c16', name: 'Viagens', parentId: 'c15' },
  { id: 'c17', name: 'Assinaturas' },
  { id: 'c18', name: 'Educação' },
  { id: 'c19', name: 'Compras' },
  { id: 'c20', name: 'Vestuário', parentId: 'c19' },
  { id: 'c21', name: 'Pets' },
  { id: 'c22', name: 'Impostos e Taxas' },
  { id: 'c23', name: 'Presentes' },
  { id: 'c24', name: 'Salário' },
  { id: 'c25', name: 'Rendimentos' },
  { id: 'c26', name: 'Cuidados Pessoais' },
];

const HISTORY: [description: string, categoryId: string, amount: number, direction?: TransactionDirection][] = [
  ['SUPERMERCADO SAO JORGE LJ 12', 'c02', 310], ['Mercado da esquina', 'c02', 45], ['PAG*HortifrutiBomPreco', 'c02', 62],
  ['IFD*PIZZARIA DO GINO', 'c03', 78], ['Almoço com o time', 'c03', 42], ['BAR DO LUIZ FERNANDES', 'c03', 96], ['MP*QUIOSQUEDAPRAIA', 'c03', 38],
  ['PIX ENVIADO ROBERTO ALMEIDA NUNES', 'c05', 2200], ['PIX ENVIADO ROBERTO ALMEIDA NUNES', 'c05', 2200],
  ['ENEL DISTRIBUICAO SP', 'c06', 180], ['SABESP', 'c06', 75], ['CLARO RESIDENCIAL', 'c06', 129],
  ['PIX SEU JORGE ENCANADOR', 'c07', 250], ['UBER *TRIP HELP.UBER.COM', 'c08', 23], ['99APP *99APP', 'c08', 18], ['Recarga bilhete único', 'c08', 50],
  ['AUTO POSTO BANDEIRANTES', 'c10', 210], ['POSTO SHELL KM 32', 'c10', 190], ['CENTRO AUTOMOTIVO DOIS IRMAOS', 'c11', 640],
  ['DROGASIL 1482', 'c13', 54], ['DROGA RAIA 0921 SAO PAULO', 'c13', 33], ['SMARTFIT PINHEIROS', 'c14', 119], ['DRA HELENA COUTO', 'c12', 350],
  ['CINEMARK ELDORADO', 'c15', 64], ['AIRBNB * HMXK29', 'c16', 890], ['NETFLIX.COM', 'c17', 44], ['DL*GOOGLE YOUTUBE', 'c17', 24], ['SPOTIFY BR', 'c17', 21],
  ['ESCOLA PEQUENO PRINCIPE', 'c18', 1450], ['UDEMY', 'c18', 27], ['MERCADOLIVRE*TECHSTORE', 'c19', 230], ['AMAZON BR', 'c19', 88], ['SHOPEE *LOJINHADALU', 'c20', 59],
  ['LOJAS RENNER FL 33', 'c20', 199], ['PETZ MARGINAL', 'c21', 145], ['IOF COMPRA INTERNACIONAL', 'c22', 4], ['TARIFA PACOTE SERVICOS', 'c22', 32],
  ['Presente aniversário mãe', 'c23', 150], ['BARBEARIA NAVALHA', 'c26', 60], ['O BOTICARIO', 'c26', 130],
  ['PAGTO SALARIO ACME TECNOLOGIA', 'c24', 7800, 'income'], ['REND PAGO APLIC AUT MAIS', 'c25', 3, 'income'],
];

export const syntheticHistory: CategorizedEntry[] = HISTORY.map(([description, categoryId, amount, direction = 'expense'], index) => ({
  id: 'h' + index, description, categoryId, amount, direction, date: new Date(Date.UTC(2026, 0, 1 + index)),
}));

export interface HeldOutCase {
  description: string;
  /** null: a careful person could not tell, so the field must stay empty. */
  expected: string | null;
  direction?: TransactionDirection;
  group: 'known merchant' | 'new merchant' | 'typed by hand' | 'undecidable';
}

function group(name: HeldOutCase['group'], rows: [string, string | null, TransactionDirection?][]): HeldOutCase[] {
  return rows.map(([description, expected, direction = 'expense']) => ({ description, expected, direction, group: name }));
}

/** Labels were written before the first run and were not changed afterwards. */
export const heldOutCases: HeldOutCase[] = [
  ...group('known merchant', [
    ['COMPRA CARTAO 14/03 SUPERMERCADO SAO JORGE LJ 07', 'c02'], ['MERCADO DA ESQUINA 22/02 18:41', 'c02'],
    ['IFOOD *PIZZARIA DO GINO', 'c03'], ['BAR DO LUIZ FERNANDES SAO PAULO BR', 'c03'], ['MP *QUIOSQUEDAPRAIA', 'c03'],
    ['PIX ROBERTO ALMEIDA NUNES 05/04', 'c05'], ['DEB AUTOM ENEL DISTRIBUICAO 0098231', 'c06'], ['PAGTO CONTA SABESP 03/2026', 'c06'],
    ['UBER *TRIP', 'c08'], ['99 *99APP', 'c08'], ['AUTO POSTO BANDEIRANTES LTDA', 'c10'], ['CENTRO AUTOMOTIVO DOIS IRMAOS PARC 02/06', 'c11'],
    ['DROGASIL 0077 CAMPINAS', 'c13'], ['SMARTFIT PINHEIROS 04/12', 'c14'], ['PIX DRA HELENA COUTO', 'c12'], ['NETFLIX.COM SAO PAULO BR', 'c17'],
    ['ESCOLA PEQUENO PRINCIPE MENSALIDADE 04', 'c18'], ['LOJAS RENNER FL 08 PARC 01/03', 'c20'], ['PETZ 0231', 'c21'], ['TARIFA PACOTE DE SERVICOS 04/26', 'c22'],
    ['CREDITO SALARIO ACME TECNOLOGIA', 'c24', 'income'], ['REND PAGO APLIC AUT MAIS', 'c25', 'income'],
  ]),
  ...group('new merchant', [
    ['CARREFOUR HIPER 0332', 'c02'], ['ASSAI ATACADISTA LJ141', 'c02'], ['PAO DE ACUCAR-1290', 'c02'], ['SACOLAO DA VILA', 'c02'], ['ACOUGUE BOI FELIZ', 'c02'],
    ['MC DONALDS 455', 'c03'], ['PAG*ChurrascariaGaucha', 'c03'], ['OUTBACK STEAKHOUSE', 'c03'], ['RAPPI*RAPPI BRASIL', 'c03'], ['CAFE DO PONTO', 'c03'],
    ['IFD*HAMBURGUERIA 1903', 'c03'], ['SUSHI YAMA', 'c03'], ['PANIFICADORA REAL', 'c01'], ['TEMAKERIA MAKIS', 'c03'], ['COMGAS', 'c06'],
    ['TELEFONICA BRASIL S A', 'c06'], ['CPFL PAULISTA', 'c06'], ['LEROY MERLIN MORUMBI', 'c07'], ['CABIFY', 'c08'], ['METRO SP BILHETERIA', 'c08'],
    ['IPIRANGA ROD ANHANGUERA', 'c10'], ['PETROBRAS PREMMIA', 'c10'], ['SEM PARAR 05/26', 'c09'], ['ESTAPAR SHOPPING', 'c09'], ['BORRACHARIA DO ZE', 'c11'],
    ['DROGARIA SAO PAULO 412', 'c13'], ['PAGUE MENOS 88', 'c13'], ['FLEURY MEDICINA E SAUDE', 'c12'], ['LABORATORIO DELBONI', 'c12'], ['WELLHUB', 'c14'],
    ['INGRESSO.COM', 'c15'], ['STEAMGAMES.COM 4259522', 'c15'], ['LATAM AIRLINES PARC 03/10', 'c16'], ['BOOKING.COM HOTEL', 'c16'], ['DECOLAR', 'c16'],
    ['DISNEY PLUS', 'c17'], ['OPENAI *CHATGPT SUBSCR', 'c17'], ['APPLE.COM/BILL', 'c17'], ['ALURA CURSOS', 'c18'], ['COLEGIO OBJETIVO', 'c18'],
    ['MAGAZINE LUIZA', 'c19'], ['ALIEXPRESS', 'c19'], ['RIACHUELO 220', 'c20'], ['C&A MODAS', 'c20'], ['CENTAURO CE67', 'c20'],
    ['COBASI PINHEIROS', 'c21'], ['CLINICA VETERINARIA AMIGO FIEL', 'c21'], ['IPTU 2026 PARCELA 3', 'c22'], ['DARF RECEITA FEDERAL', 'c22'], ['ANUIDADE CARTAO', 'c22'],
    ['SEPHORA IGUATEMI', 'c26'], ['STUDIO DE UNHAS DA CARLA', 'c26'], ['CONDOMINIO ED AURORA', 'c04'], ['KALUNGA', 'c18'], ['DECATHLON', 'c19'],
    ['DIVIDENDOS ITSA4', 'c25', 'income'], ['REMUNERACAO MENSAL EMPRESA XPTO', 'c24', 'income'],
  ]),
  ...group('typed by hand', [
    ['Compras do mês no mercado', 'c02'], ['feira de domingo', 'c02'], ['Jantar aniversário de casamento', 'c03'], ['pizza sexta', 'c03'], ['cerveja com os amigos', 'c03'],
    ['aluguel abril', 'c05'], ['conta de luz', 'c06'], ['internet de casa', 'c06'], ['conserto da torneira', 'c07'], ['corrida pro aeroporto', 'c08'],
    ['Gasolina', 'c10'], ['troca de óleo', 'c11'], ['pneus novos', 'c11'], ['seguro do carro', 'c09'], ['remédio pra gripe', 'c13'], ['consulta dermatologista', 'c12'],
    ['dentista', 'c12'], ['cinema com a Ana', 'c15'], ['passagem aérea Salvador', 'c16'], ['hotel em Gramado', 'c16'], ['curso de inglês', 'c18'], ['material escolar', 'c18'],
    ['tênis de corrida', 'c20'], ['ração do Thor', 'c21'], ['banho e tosa', 'c21'], ['multa de trânsito', 'c22'], ['presente do Pedro', 'c23'], ['corte de cabelo', 'c26'],
    ['salário de abril', 'c24', 'income'], ['fogão novo', 'c19'],
  ]),
  ...group('undecidable', [
    ['PIX ENVIADO MARIA SOUZA', null], ['TED 341 0982 12345-6', null], ['PAGAMENTO FATURA CARTAO', null], ['PIX QR CODE 88213', null], ['PAG*JoseCarlos', null],
    ['COMPRA NO DEBITO', null], ['transferência', null], ['PIX RECEBIDO ANA LIMA', null, 'income'], ['Diversos', null], ['MP*GFS2210', null],
  ]),
];
