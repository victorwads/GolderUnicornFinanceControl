import type { TransactionDirection } from './types';

export interface MerchantConcept {
  id: string;
  /** Comma separated words or phrases, without accents. A final * matches any ending. */
  merchants: string;
  /**
   * Names the user may have given to this category, from the most specific tier to the broadest.
   * Options inside a tier are separated by |. Only the first tier found among the user's categories is used.
   */
  categoryNames: string[];
  /** 'weak' marks merchants that sell everything: they can be suggested, but never fill the field alone. */
  strength?: 'weak';
  direction?: TransactionDirection;
}

const HOME = 'moradia|habitacao|casa|lar|residencia|housing|home';
const BILLS = 'contas casa|contas fixas|contas mensais|contas|utilidades|servicos publicos|bills|utilities';
const FOOD = 'alimentacao|comida|alimentos|food';
const EATING_OUT = 'restaurante|comer fora|lanche|refeicao|bar restaurante|restaurants';
const TRANSPORT = 'transporte|mobilidade|locomocao|deslocamento|transport|transportation';
const CAR = 'carro|veiculo|automovel|moto|car';
const LEISURE = 'lazer|entretenimento|diversao|leisure|entertainment';
const HEALTH = 'saude|bem estar|health';
const SHOPPING = 'compras|compras online|shopping';
const INCOME = 'renda|receita|ganho|entrada|income';
const FINANCE = 'financeiro|financas|servicos financeiros|banco';

export const MERCHANT_CONCEPTS: MerchantConcept[] = [
  {
    id: 'groceries',
    merchants: 'supermerc*, mercado, mercadinho, minimercado, mercearia, hipermercado, hiper, atacad*, carrefour, pao de acucar, assai, sams club, makro, hortifruti*, sacolao, quitanda, feira, acougue, emporio, zaffari, angeloni, prezunic, guanabara, muffato, savegnago, st marche, extra hiper, dia supermercado, oxxo',
    categoryNames: ['supermercado|mercado|feira|hortifruti|groceries', FOOD, HOME],
  },
  {
    id: 'delivery',
    merchants: 'ifood, rappi, uber eats, ubereats, aiqfome, ze delivery, ninetyninefood, delivery',
    categoryNames: ['delivery|ifood', EATING_OUT, FOOD],
  },
  {
    id: 'restaurant',
    merchants: 'restaur*, pizzaria*, pizza, churrascar*, rodizio, hamburgue*, burger*, lanchonete, lanche*, sushi, temak*, almoco, jantar, cafeteria, cafe, sorvet*, gelato, acai, espetinho*, pastelaria, doceria, confeitaria, mcdonald*, mc donald*, burger king, bobs, habibs, giraffas, outback, subway, spoleto, china in box, kfc, popeyes, starbucks, coco bambu, madero, dominos, cacau show',
    categoryNames: [EATING_OUT, 'delivery', FOOD, LEISURE],
  },
  {
    id: 'bakery',
    merchants: 'padaria, panific*, padoca',
    categoryNames: ['padaria', FOOD, EATING_OUT, 'mercado|supermercado'],
  },
  {
    id: 'bar',
    merchants: 'bar, boteco, choperia, cervejaria, pub, balada, happy hour',
    categoryNames: ['bar|balada', EATING_OUT, LEISURE, FOOD],
  },
  {
    id: 'ride',
    merchants: 'uber, uber trip, ninetynine, cabify, indrive, taxi, corrida taxi',
    categoryNames: ['uber|taxi|aplicativo transporte|corrida', TRANSPORT],
  },
  {
    id: 'transit',
    merchants: 'metro, cptm, sptrans, bilhete unico, onibus, brt, riocard, autopass, trem, vlt',
    categoryNames: ['transporte publico|onibus|metro', TRANSPORT],
  },
  {
    id: 'fuel',
    merchants: 'posto, auto posto, shell, shell box, ipiranga, petrobras, gasolina, etanol, combustivel, abastec*',
    categoryNames: ['combustivel|gasolina|abastecimento|posto|fuel', CAR, TRANSPORT],
  },
  {
    id: 'parking',
    merchants: 'estapar, estacionamento, estac, zona azul, sem parar, veloe, conectcar, pedagio, ecovias, autoban, parking',
    categoryNames: ['estacionamento|pedagio|parking', CAR, TRANSPORT],
  },
  {
    id: 'car-service',
    merchants: 'oficina, mecanic*, borrachar*, pneu*, auto pecas, autopecas, lava jato, lava rapido, troca oleo, detran, licenciamento, revisao carro, funilaria, alinhamento, balanceamento',
    categoryNames: ['manutencao carro|manutencao veiculo|manutencao automovel|oficina|mecanico', CAR, TRANSPORT],
  },
  {
    id: 'car-tax',
    merchants: 'ipva',
    categoryNames: ['ipva', CAR, 'imposto|tributo|taxes', TRANSPORT],
  },
  {
    id: 'pharmacy',
    merchants: 'farmacia*, farma, drogaria*, drogasil, droga raia, raia, pague menos, panvel, ultrafarma, extrafarma, nissei, remedio*, medicamento*',
    categoryNames: ['farmacia|medicamento|remedio|pharmacy', HEALTH],
  },
  {
    id: 'medical',
    merchants: 'hospital, clinica, laboratorio, medico, medica, consulta medica, exame*, fleury, lavoisier, fisioterap*, oftalmo*, dermato*, pediatra, cardiolog*, pronto socorro, vacina*, raio x',
    categoryNames: ['medico|consulta|consulta medica|exame', HEALTH],
  },
  { id: 'dentist', merchants: 'dentista, odonto*, ortodont*', categoryNames: ['dentista', HEALTH] },
  { id: 'therapy', merchants: 'psicolog*, terapia, terapeuta, psiquiatra', categoryNames: ['terapia|psicologo', HEALTH] },
  {
    id: 'health-plan',
    merchants: 'unimed, amil, hapvida, notredame, intermedica, prevent senior, bradesco saude, sulamerica saude, plano saude',
    categoryNames: ['plano saude|convenio', HEALTH, 'seguro'],
  },
  {
    id: 'gym',
    merchants: 'smart fit, smartfit, bluefit, bio ritmo, academia, gympass, wellhub, totalpass, crossfit, pilates, natacao, personal trainer',
    categoryNames: ['academia|esporte|fitness|gym', HEALTH, LEISURE],
  },
  {
    id: 'beauty',
    merchants: 'salao, barbear*, barbeiro, cabeleireir*, corte cabelo, manicure, estetica, boticario, natura, sephora, perfumaria, cosmetic*, depilacao, maquiagem',
    categoryNames: ['beleza|salao|cuidado pessoal|estetica|barbearia|higiene', HEALTH, SHOPPING],
  },
  {
    id: 'streaming',
    merchants: 'netflix, spotify, disney*, hbo*, prime video, amazon prime, amazonprime*, globoplay, deezer, youtube, crunchyroll, paramount*, apple tv, twitch, telecine',
    categoryNames: ['streaming', 'assinatura|servicos digitais|subscriptions', LEISURE],
  },
  {
    id: 'software',
    merchants: 'google one, google storage, google workspace, icloud, apple bill, microsoft, adobe, chatgpt, openai, github, notion, dropbox, canva, figma, assinatura',
    categoryNames: ['assinatura|software|servicos digitais|aplicativo|subscriptions', 'tecnologia|informatica', LEISURE],
  },
  {
    id: 'games',
    merchants: 'steam*, playstation, psn, xbox, nintendo, epic games, riot games, roblox, nuuvem',
    categoryNames: ['jogo|game', LEISURE],
  },
  {
    id: 'events',
    merchants: 'cinema*, cinepolis, kinoplex, uci cinemas, ingresso*, sympla, eventim, ticketmaster, teatro, show, museu',
    categoryNames: ['cinema|evento|show|cultura', LEISURE],
  },
  {
    id: 'travel',
    merchants: 'latam, gol linhas, azul linhas, airbnb, booking, decolar, hotel*, hoteis, pousada, hostel, cvc, milhas, maxmilhas, localiza, movida, unidas aluguel, aluguel carro, passagem aerea, passagens aereas, clickbus, buser',
    categoryNames: ['viagem|passagem|hospedagem|turismo|ferias|travel', LEISURE],
  },
  {
    id: 'clothing',
    merchants: 'renner, cea, riachuelo, zara, lojas marisa, hering, pernambucanas, shein, nike, adidas, centauro, netshoes, arezzo, dafiti, roupa*, calcado*, sapato*, tenis, camisa*',
    categoryNames: ['roupa|vestuario|calcado|moda|clothing', SHOPPING],
  },
  {
    id: 'marketplace',
    merchants: 'amazon, amzn, mercado livre, mercadolivre, shopee, aliexpress, temu, magalu, magazine luiza, americanas, casas bahia, submarino, ponto frio',
    categoryNames: [SHOPPING],
    strength: 'weak',
  },
  {
    id: 'electronics',
    merchants: 'kabum, fast shop, fastshop, pichau, terabyte, apple store, samsung, notebook',
    categoryNames: ['eletronico|tecnologia|informatica|electronics', SHOPPING],
  },
  {
    id: 'home-goods',
    merchants: 'leroy merlin, telhanorte, tok stok, tokstok, camicado, madeiramadeira, madeira madeira, ferragens, ferragista, material construcao, materiais construcao, moveis, eletricista, encanador, reforma, marceneiro',
    categoryNames: ['manutencao casa|manutencao moradia|manutencao lar|reforma|moveis|decoracao', HOME, SHOPPING],
  },
  {
    id: 'rent',
    merchants: 'aluguel, quinto andar, quintoandar, imobiliaria, financiamento imobiliario',
    categoryNames: ['aluguel|financiamento imobiliario|rent', HOME],
  },
  { id: 'condo', merchants: 'condominio, condominial', categoryNames: ['condominio', HOME] },
  {
    id: 'power',
    merchants: 'enel, cemig, copel, light servicos, cpfl, eletropaulo, celesc, coelba, energisa, equatorial energia, neoenergia, energia, luz',
    categoryNames: ['luz|energia|energia eletrica|eletricidade', BILLS, HOME],
  },
  {
    id: 'water',
    merchants: 'sabesp, cedae, copasa, sanepar, corsan, caesb, embasa, compesa, saneamento, agua esgoto, agua',
    categoryNames: ['agua|agua esgoto', BILLS, HOME],
  },
  {
    id: 'gas',
    merchants: 'comgas, naturgy, ultragaz, liquigas, supergasbras, botijao, gas',
    categoryNames: ['gas', BILLS, HOME],
  },
  {
    id: 'telecom',
    merchants: 'vivo, claro, tim, telefonica, algar, oi fibra, internet, telefone, telefonia, celular, recarga celular, fibra',
    categoryNames: ['internet|telefone|celular|telefonia|telecomunicacao', BILLS, HOME],
  },
  {
    id: 'education',
    merchants: 'escola, colegio, faculdade, universidade, curso*, udemy, alura, coursera, duolingo, material escolar, matricula, ingles',
    categoryNames: ['educacao|escola|curso|estudo|faculdade|education'],
  },
  {
    id: 'books',
    merchants: 'livraria, livro*, saraiva, leitura, kindle, papelaria',
    categoryNames: ['livro', 'educacao|estudo|education', LEISURE],
  },
  {
    id: 'kids',
    merchants: 'ri happy, brinquedo*, fralda*, creche, baba',
    categoryNames: ['filho|crianca|bebe|kids', 'brinquedo'],
  },
  {
    id: 'pets',
    merchants: 'petz, cobasi, petlove, pet, pet shop, petshop, veterinari*, racao, banho tosa',
    categoryNames: ['pet|animal|animal estimacao|cachorro|gato|pets'],
  },
  {
    id: 'home-tax',
    merchants: 'iptu',
    categoryNames: ['iptu', 'imposto|tributo|taxes', HOME],
  },
  {
    id: 'taxes',
    merchants: 'darf, receita federal, inss, simples nacional, imposto*, irpf',
    categoryNames: ['imposto|tributo|taxes', 'taxa'],
  },
  {
    id: 'bank-fees',
    merchants: 'tarifa*, anuidade, iof, juros, cesta servicos, encargos',
    categoryNames: ['tarifa|taxa bancaria|tarifa bancaria|taxa|juro|encargo|despesa bancaria|fees', FINANCE],
  },
  {
    id: 'loan',
    merchants: 'emprestimo, consignado, financiamento, crediario',
    categoryNames: ['emprestimo|financiamento|divida|loan', FINANCE],
  },
  {
    id: 'insurance',
    merchants: 'porto seguro, seguro*, seguradora, tokio marine, allianz, mapfre',
    categoryNames: ['seguro|insurance'],
  },
  { id: 'gifts', merchants: 'presente*', categoryNames: ['presente|gifts'] },
  { id: 'donations', merchants: 'doacao, dizimo, oferta igreja, igreja', categoryNames: ['doacao|dizimo|caridade|igreja|donations'] },
  {
    id: 'housekeeping',
    merchants: 'diarista, faxina, faxineira, lavanderia',
    categoryNames: ['diarista|faxina|limpeza|servicos domesticos|lavanderia', HOME],
  },
  { id: 'cash', merchants: 'saque', categoryNames: ['saque|dinheiro|cash'] },
  {
    id: 'investments',
    merchants: 'investimento*, cdb, tesouro direto, corretora, poupanca, aplicacao',
    categoryNames: ['investimento|poupanca|reserva|investments', FINANCE],
    direction: 'expense',
  },
  {
    id: 'salary',
    merchants: 'salario, folha, proventos, holerite, decimo terceiro',
    categoryNames: ['salario|salary', INCOME],
    direction: 'income',
  },
  {
    id: 'yield',
    merchants: 'rendimento*, dividendo*, jcp, juros sobre capital',
    categoryNames: ['rendimento|dividendo', 'investimento|investments', INCOME],
    direction: 'income',
  },
  {
    id: 'freelance',
    merchants: 'freela*, honorarios, prestacao servicos',
    categoryNames: ['freelance|freela|renda extra|trabalho', INCOME],
    direction: 'income',
  },
];
