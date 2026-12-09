export const CAMPOS_CARTAO = { nome: "Nome", matricula: "Matrícula", funcao: "Função", ano: "Membro desde", telefone:"Telefone", foto: "Foto",
  batismo: "Data de batismo", pai: "Pai", mae: "Mãe", nascimento: "Data de nascimento", estado_civil: "Estado civil",
  rg: "RG", cpf: "CPF", emissao: "Data de emissão", naturalidade: "Natural de" };
export const LIMITE_ARTE = 6 * 1024 * 1024;

export function modeloInicial() {
  // Posições medidas na arte oficial (frente, verso com a Constituição e verso simplificado), 85,6 × 54 mm sem sangria.
  const field = (lado, x, y, w, h, pt, extra = {}) => ({ lado, x, y, w, h, pt, cor: "#0f2347", fonte: "sans", negrito: false, alinhar: "esquerda", ...extra });
  const centro = (x, y, w, h, pt) => ({ x, y, w, h, pt, alinhar: "centro" });
  return { largura: 85.6, altura: 54, sangria: 0, campos: {
    nome: field("frente", 3.96, 27.15, 53.77, 2.49, 7, { negrito: true }),
    funcao: field("frente", 3.96, 33.28, 29.85, 2.23, 6.25),
    batismo: field("frente", 36.65, 33.28, 21.08, 2.23, 6.25),
    foto: field("frente", 64.31, 20.07, 15.35, 20.82, 9),
    matricula: field("oculto", 3.96, 40, 26, 3, 6),
    ano: field("oculto", 34, 40, 18, 3, 6),
    telefone: field("oculto", 3.96, 44, 42, 3, 6),
    pai: field("verso", 3.8, 11.45, 37.61, 1.7, 4.75),
    mae: field("verso", 44.03, 11.45, 37.72, 1.7, 4.75),
    nascimento: field("verso", 3.8, 15.82, 23.27, 1.87, 5.25),
    estado_civil: field("verso", 29.75, 15.82, 23.81, 1.87, 5.25),
    naturalidade: field("verso", 56.23, 15.82, 25.52, 1.87, 5.25),
    rg: field("verso", 3.8, 20.37, 23.27, 1.87, 5.25),
    cpf: field("verso", 29.75, 20.37, 23.81, 1.87, 5.25),
    emissao: field("verso", 56.23, 20.37, 25.52, 1.87, 5.25)
  },
  // O verso simplificado (demais cargos) tem as linhas em outro lugar e o texto centralizado.
  posicoesVerso2: {
    pai: centro(8.03, 16.59, 33.38, 2.67, 7.5),
    mae: centro(44.14, 16.59, 33.38, 2.67, 7.5),
    nascimento: centro(8.03, 28.63, 20.65, 2.67, 7.5),
    estado_civil: centro(32.47, 28.63, 20.6, 2.67, 7.5),
    naturalidade: centro(56.87, 28.63, 20.65, 2.67, 7.5),
    rg: centro(8.03, 40.35, 20.65, 2.67, 7.5),
    cpf: centro(32.47, 40.35, 20.6, 2.67, 7.5),
    emissao: centro(56.87, 40.35, 20.65, 2.67, 7.5)
  }};
}

// Modelos salvos antes dos campos novos recebem os campos que faltam, ocultos.
export function completarModelo(model) {
  const base = modeloInicial();
  const faltantes = Object.fromEntries(Object.entries(base.campos).map(([k, c]) => [k, { ...c, lado: "oculto" }]));
  return { ...base, ...model, campos: { ...faltantes, ...(model?.campos || {}) } };
}

function medida(value, min, max) {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

// As posições partem do canto superior esquerdo do tamanho de corte, em mm.
export function conferirModelo(model, comVerso) {
  if (!model || !medida(model.largura,30,160) || !medida(model.altura,25,160) || !medida(model.sangria,0,5)) {
    throw new Error("Confira o tamanho de corte e a sangria, em milímetros.");
  }
  let ativos = 0;
  for (const [key,label] of Object.entries(CAMPOS_CARTAO)) {
    const c = model.campos?.[key];
    if (!c || !["frente","verso","oculto"].includes(c.lado)) throw new Error("Escolha a posição de " + label + ".");
    if (c.lado === "oculto") continue;
    ativos++;
    if (c.lado === "verso" && !comVerso) throw new Error(label + " está no verso. Adicione a arte do verso ou mude o campo de lado.");
    if (!medida(c.x,0,model.largura) || !medida(c.y,0,model.altura) || !medida(c.w,1,model.largura) || !medida(c.h,1,model.altura) ||
        c.x+c.w > model.largura+0.005 || c.y+c.h > model.altura+0.005) {
      throw new Error("A caixa de " + label + " precisa caber dentro do tamanho de corte.");
    }
    if (key !== "foto" && (!medida(c.pt,4,50) || !/^#[0-9a-f]{6}$/i.test(c.cor) || !["sans","serif"].includes(c.fonte) ||
      !["esquerda","centro","direita"].includes(c.alinhar) || typeof c.negrito !== "boolean")) throw new Error("Confira a tipografia de " + label + ".");
  }
  if (!ativos) throw new Error("Ative pelo menos um campo de personalização.");
  return model;
}

export function pendenciasDaFicha(campos, ficha) {
  return Object.keys(CAMPOS_CARTAO).filter(k => campos[k].lado !== "oculto" && !(k === "foto" ? ficha.tem_foto : ficha[k])).map(k => CAMPOS_CARTAO[k]);
}

