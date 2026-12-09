import { modeloInicial, completarModelo, conferirModelo, LIMITE_ARTE, pendenciasDaFicha } from "../site/assets/impressao/modelo.js";
import { chaveBusca, limparTexto, mostrarTelefone, mostrarData, mostrarCpf, dataValida, hojeSP, validarDados, versoDaFuncao, SITUACOES, VERSAO_CONSENTIMENTO } from "../site/assets/dados.js";

const encoder = new TextEncoder();
const SESSION_COOKIE = "__Host-misrrev";
const SESSION_SECONDS = 4 * 60 * 60;
const SESSION_LONG_SECONDS = 30 * 24 * 60 * 60;
const PHOTO_LIMIT = 480 * 1024;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const EXTRA_COLUMNS = ["nascimento","batismo","pai","mae","estado_civil","rg","cpf","naturalidade"];
const MEMBER_COLUMNS = "id, protocolo, nome, telefone, ano, funcao, " + EXTRA_COLUMNS.join(", ") + ", emissao, funcao_solicitada, funcao_aprovada, matricula, situacao, recebido_em, atualizado_em, revisao, foto IS NOT NULL AS tem_foto";
const SAFETY_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'"
};

class HttpError extends Error {
  constructor(status, message, fields, headers = {}) {
    super(message);
    this.status = status;
    this.fields = fields;
    this.headers = headers;
  }
}

function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { ...SAFETY_HEADERS, ...headers } });
}

function requireMethod(request, method) {
  if (request.method !== method) throw new HttpError(405, "Método indisponível.", undefined, { Allow: method });
}

function methodOrigin(request, url) {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
  if (request.headers.get("Origin") !== url.origin) throw new HttpError(403, "Reabra o site da igreja para continuar.");
}

async function readBytes(request, limit) {
  if (Number(request.headers.get("Content-Length")) > limit) throw new HttpError(413, "O arquivo ou formulário excede o tamanho permitido.");
  if (!request.body) throw new HttpError(400, "O envio está vazio.");
  const reader = request.body.getReader();
  const parts = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new HttpError(413, "O arquivo ou formulário excede o tamanho permitido.");
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}

async function readJson(request) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new HttpError(415, "Envie o formulário pelo site da igreja.");
  }
  const bytes = await readBytes(request, 8192);
  try {
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw new HttpError(400, "Não foi possível ler o formulário.");
  }
}

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, "0")).join("");
}

function secretKey(secret) {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function keyedHash(key, value) {
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
}

async function rateLimit(db, request, key, purpose, limit, windowSeconds) {
  const now = Math.floor(Date.now() / 1000);
  const slot = Math.floor(now / windowSeconds);
  const expiry = (slot + 1) * windowSeconds;
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const bucket = await keyedHash(key, ["limite", purpose, ip, slot].join("|"));
  const statements = [
    db.prepare("DELETE FROM limites WHERE expira <= ?").bind(now),
    db.prepare("INSERT INTO limites(chave,tentativas,expira) VALUES(?,1,?) ON CONFLICT(chave) DO UPDATE SET tentativas=tentativas+1 WHERE tentativas < ? RETURNING tentativas").bind(bucket, expiry, limit)
  ];
  const result = await db.batch(statements);
  if (!result[1].results.length) {
    throw new HttpError(429, "Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente novamente.", undefined, { "Retry-After": String(expiry - now) });
  }
}

function checkedFields(data) {
  const result = validarDados(data);
  if (Object.keys(result.errors).length) throw new HttpError(422, "Confira os campos indicados.", result.errors);
  return result.fields;
}

async function submit(request, db, key) {
  requireMethod(request, "POST");
  const data = await readJson(request);
  if (!UUID.test(data.solicitacao) || data.consentimento !== true || data.versaoConsentimento !== VERSAO_CONSENTIMENTO) {
    throw new HttpError(422, "Confira a autorização e envie pelo formulário atualizado.");
  }
  const values = checkedFields(data);
  await rateLimit(db, request, key, "cadastro", 120, 900);
  const digest = hex(await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(values))));
  const id = crypto.randomUUID();
  const code = "MR-" + id.replace(/-/g, "").slice(-12).toUpperCase().match(/.{4}/g).join("-");
  const time = new Date().toISOString();
  const inserted = await db.prepare(
    "INSERT INTO membros(id,solicitacao,resumo_envio,protocolo,nome,nome_busca,telefone,ano,funcao,funcao_solicitada," + EXTRA_COLUMNS.join(",") + ",consentimento_versao,recebido_em,atualizado_em) VALUES(?,?,?,?,?,?,?,?,?,?," + EXTRA_COLUMNS.map(() => "?").join(",") + ",?,?,?) ON CONFLICT(solicitacao) DO NOTHING RETURNING protocolo"
  ).bind(id, data.solicitacao, digest, code, values.nome, chaveBusca(values.nome), values.telefone, values.ano, values.funcao, values.funcao, ...EXTRA_COLUMNS.map(k => values[k]), VERSAO_CONSENTIMENTO, time, time).first();
  if (inserted) return json({ protocolo: inserted.protocolo }, 201);
  const existing = await db.prepare("SELECT protocolo, resumo_envio FROM membros WHERE solicitacao=?").bind(data.solicitacao).first();
  if (existing?.resumo_envio !== digest) throw new HttpError(409, "Este envio já foi registrado com outros dados. Para uma correção, fale com a Julia.");
  return json({ protocolo: existing.protocolo });
}

function cookie(token, maxAge) {
  return SESSION_COOKIE + "=" + token + "; Path=/; Max-Age=" + maxAge + "; HttpOnly; Secure; SameSite=Strict";
}

async function signIn(request, db, secret, key) {
  requireMethod(request, "POST");
  const data = await readJson(request);
  await rateLimit(db, request, key, "login", 8, 900);
  const provided = typeof data.senha === "string" && data.senha.length <= 256 ? data.senha : "";
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(secret));
  if (!(await crypto.subtle.verify("HMAC", key, signature, encoder.encode(provided)))) throw new HttpError(401, "Senha incorreta.");
  const raw = hex(crypto.getRandomValues(new Uint8Array(32)));
  const hash = await keyedHash(key, "sessao|" + raw);
  const now = Math.floor(Date.now() / 1000);
  const seconds = data.manter === true ? SESSION_LONG_SECONDS : SESSION_SECONDS;
  await db.batch([
    db.prepare("DELETE FROM sessoes WHERE expira <= ?").bind(now),
    db.prepare("INSERT INTO sessoes(chave,expira) VALUES(?,?)").bind(hash, now + seconds)
  ]);
  return json({ ok: true }, 200, { "Set-Cookie": cookie(raw, seconds) });
}

async function authorize(request, db, key) {
  const part = (request.headers.get("Cookie") || "").split(";").map(item => item.trim()).find(item => item.startsWith(SESSION_COOKIE + "="));
  const raw = part?.slice(SESSION_COOKIE.length + 1);
  if (!/^[a-f0-9]{64}$/.test(raw || "")) throw new HttpError(401, "Entre com a senha da secretaria.");
  const hash = await keyedHash(key, "sessao|" + raw);
  const session = await db.prepare("SELECT 1 AS ok FROM sessoes WHERE chave=? AND expira>?").bind(hash, Math.floor(Date.now() / 1000)).first();
  if (!session) throw new HttpError(401, "Sua sessão terminou. Entre novamente.");
  return hash;
}

function filterFor(data) {
  const status = data.situacao || "";
  if (status && !Object.hasOwn(SITUACOES, status)) throw new HttpError(422, "A situação selecionada é inválida.");
  const term = chaveBusca(data.busca).slice(0, 100);
  const clauses = [];
  const args = [];
  if (status) {
    clauses.push("situacao=?");
    args.push(status);
  }
  if (term) {
    clauses.push("(instr(nome_busca,?)>0 OR instr(lower(protocolo),?)>0 OR instr(COALESCE(matricula,''),?)>0 OR instr(telefone,?)>0 OR instr(COALESCE(cpf,''),?)>0)");
    const tel = /^[0-9+()\s-]+$/.test(term) ? (term.replace(/\D/g,"") || term) : term;
    args.push(term, term, term, tel, tel);
  }
  return { sql: clauses.length ? " WHERE " + clauses.join(" AND ") : "", args };
}

async function listMembers(request, db) {
  requireMethod(request, "POST");
  const data = await readJson(request);
  const f = filterFor(data);
  const page = Number(data.pagina) || 1;
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) throw new HttpError(422, "Página inválida.");
  const limit = 24;
  const [count, rows] = await db.batch([
    db.prepare("SELECT COUNT(*) AS total FROM membros" + f.sql).bind(...f.args),
    db.prepare("SELECT " + MEMBER_COLUMNS + " FROM membros" + f.sql + " ORDER BY ordem DESC LIMIT ? OFFSET ?").bind(...f.args, limit, (page - 1) * limit)
  ]);
  return json({ membros: rows.results, total: count.results[0].total, pagina: page, porPagina: limit });
}

function csvCell(value) {
  let text = value == null ? "" : String(value);
  if (/^[\s]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

async function exportMembers(request, db) {
  requireMethod(request, "POST");
  const f = filterFor(await readJson(request));
  const data = await db.prepare("SELECT protocolo,nome,telefone,ano,funcao," + EXTRA_COLUMNS.join(",") + ",emissao,funcao_solicitada,funcao_aprovada,matricula,situacao,foto IS NOT NULL AS tem_foto,recebido_em FROM membros" + f.sql + " ORDER BY ordem").bind(...f.args).all();
  const header = ["Protocolo","Nome completo","Telefone com DDD","Membro desde","Função","Data de nascimento","Data de batismo","Pai","Mãe","Estado civil","RG","CPF","Natural de","Data de emissão","Cargo solicitado","Cargo confirmado","Matrícula","Situação","Foto anexada","Recebido em"];
  const rows = [header.map(csvCell).join(";")];
  const dateFormat = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });
  for (const m of data.results) {
    const time = dateFormat.format(new Date(m.recebido_em));
    rows.push([m.protocolo,m.nome,mostrarTelefone(m.telefone),m.ano,m.funcao,mostrarData(m.nascimento),mostrarData(m.batismo),m.pai,m.mae,m.estado_civil,m.rg,mostrarCpf(m.cpf),m.naturalidade,mostrarData(m.emissao),m.funcao_solicitada,m.funcao_aprovada ? "Sim" : "Não",m.matricula,SITUACOES[m.situacao],m.tem_foto ? "Sim" : "Não",time].map(csvCell).join(";"));
  }
  return new Response("\uFEFF" + rows.join("\r\n") + "\r\n", { headers: { ...SAFETY_HEADERS, "Content-Type": "text/csv; charset=UTF-8", "Content-Disposition": 'attachment; filename="cadastros-misrrev.csv"' } });
}

async function member(db, id) {
  const result = await db.prepare("SELECT " + MEMBER_COLUMNS + " FROM membros WHERE id=?").bind(id).first();
  if (!result) throw new HttpError(404, "Este cadastro não está mais disponível.");
  return result;
}

function revision(value) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw new HttpError(422, "Reabra a ficha antes de gravar.");
  return number;
}

async function checkChange(db, id, result) {
  if (result.meta.changes) return;
  await member(db, id);
  throw new HttpError(409, "Outra pessoa alterou esta ficha. Feche e abra novamente para ver os dados atuais.");
}

async function updateMember(request, db, id) {
  const data = await readJson(request);
  const values = checkedFields(data);
  const matricula = limparTexto(data.matricula);
  if (matricula && (!/^\d{1,12}$/.test(matricula) || !Number(matricula))) throw new HttpError(422, "Use de 1 a 12 dígitos para a matrícula.");
  if (!Object.hasOwn(SITUACOES, data.situacao)) throw new HttpError(422, "Selecione uma situação válida.");
  if (data.situacao === "emitido" && !matricula) throw new HttpError(422, "Informe a matrícula antes de marcar a carteirinha como emitida.");
  const aprovada = data.funcao_aprovada === true ? 1 : 0;
  if (data.situacao === "emitido" && !aprovada) throw new HttpError(422, "Confirme o cargo antes de marcar a carteirinha como emitida.");
  let emissao = limparTexto(data.emissao) || null;
  if (emissao && !dataValida(emissao)) throw new HttpError(422, "Confira a data de emissão.", { emissao: "Confira a data de emissão." });
  if (!emissao && data.situacao === "emitido") emissao = hojeSP();
  let result;
  try {
    result = await db.prepare("UPDATE membros SET nome=?,nome_busca=?,telefone=?,ano=?,funcao=?," + EXTRA_COLUMNS.map(k => k + "=?").join(",") + ",emissao=?,funcao_aprovada=?,matricula=?,situacao=?,atualizado_em=?,revisao=revisao+1 WHERE id=? AND revisao=?")
      .bind(values.nome, chaveBusca(values.nome), values.telefone, values.ano, values.funcao, ...EXTRA_COLUMNS.map(k => values[k]), emissao, aprovada, matricula || null, data.situacao, new Date().toISOString(), id, revision(data.revisao)).run();
  } catch (error) {
    if (/UNIQUE constraint/i.test(String(error.message) + " " + String(error.cause?.message))) throw new HttpError(409, "Essa matrícula já pertence a outro cadastro.");
    throw error;
  }
  await checkChange(db, id, result);
  return json(await member(db, id));
}

// Confere se os bytes são um JPEG completo (começo FFD8FF e fim FFD9).
function conferirJpeg(bytes) {
  const size = bytes.length;
  if (size < 32 || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255 || bytes[size - 2] !== 255 || bytes[size - 1] !== 217) {
    throw new HttpError(422, "Não foi possível reconhecer a foto em JPEG.");
  }
}

// Banco de fotos: guarda fotos sem dono; "usar" move a foto para a ficha e a apaga do banco.
async function bancoDeFotos(request, db, path) {
  const base = "/api/secretaria/fotos";
  if (path === base) {
    if (request.method === "GET") {
      const rows = await db.prepare("SELECT id,nome_arquivo,criada_em FROM fotos_avulsas ORDER BY criada_em DESC").all();
      return json({ fotos: rows.results });
    }
    requireMethod(request, "POST");
    if (request.headers.get("Content-Type") !== "image/jpeg") throw new HttpError(415, "Escolha uma foto compatível.");
    const bytes = await readBytes(request, PHOTO_LIMIT);
    conferirJpeg(bytes);
    let nome = "";
    try { nome = decodeURIComponent(request.headers.get("X-Nome-Arquivo") || ""); } catch {}
    nome = limparTexto(nome).slice(0, 120) || "foto.jpg";
    const total = await db.prepare("SELECT COUNT(*) AS n FROM fotos_avulsas").first();
    if (total.n >= 300) throw new HttpError(422, "O banco já tem 300 fotos. Use ou apague algumas antes de enviar mais.");
    const id = crypto.randomUUID();
    await db.prepare("INSERT INTO fotos_avulsas(id,nome_arquivo,foto,criada_em) VALUES(?,?,?,?)").bind(id, nome, bytes.buffer, new Date().toISOString()).run();
    return json({ id, nome_arquivo: nome }, 201);
  }
  const m = /^\/api\/secretaria\/fotos\/([0-9a-f-]{36})(\/usar)?$/.exec(path);
  if (!m) throw new HttpError(404, "Foto não encontrada.");
  const [, id, usar] = m;
  if (usar) {
    requireMethod(request, "POST");
    const data = await readJson(request);
    const membro = typeof data.membro === "string" ? data.membro : "";
    const rev = revision(String(data.revisao ?? ""));
    const results = await db.batch([
      db.prepare("UPDATE membros SET foto=(SELECT foto FROM fotos_avulsas WHERE id=?),atualizado_em=?,revisao=revisao+1 WHERE id=? AND revisao=? AND EXISTS (SELECT 1 FROM fotos_avulsas WHERE id=?)")
        .bind(id, new Date().toISOString(), membro, rev, id),
      // changes() é o resultado do UPDATE acima, na mesma transação: só apaga se a foto entrou na ficha.
      db.prepare("DELETE FROM fotos_avulsas WHERE id=? AND changes()>0").bind(id)
    ]);
    if (!results[0].meta.changes) {
      const existe = await db.prepare("SELECT 1 FROM fotos_avulsas WHERE id=?").bind(id).first();
      if (!existe) throw new HttpError(404, "Esta foto já foi usada ou apagada. Atualize a página.");
      await checkChange(db, membro, results[0]);
    }
    return json(await member(db, membro));
  }
  if (request.method === "DELETE") {
    await db.prepare("DELETE FROM fotos_avulsas WHERE id=?").bind(id).run();
    return json({ ok: true });
  }
  requireMethod(request, "GET");
  const row = await db.prepare("SELECT foto FROM fotos_avulsas WHERE id=?").bind(id).first();
  if (!row) throw new HttpError(404, "Esta foto já foi usada ou apagada.");
  return new Response(new Uint8Array(row.foto), { headers: { ...SAFETY_HEADERS, "Content-Type": "image/jpeg" } });
}

async function photo(request, db, id) {
  if (request.method === "GET") {
    const result = await db.prepare("SELECT foto,revisao FROM membros WHERE id=? AND foto IS NOT NULL").bind(id).first();
    const expected = request.headers.get("X-Revisao");
    if (expected && String(result?.revisao) !== expected) throw new HttpError(409,"A ficha mudou durante a montagem. Atualize o lote e gere o PDF novamente.");
    if (!result) throw new HttpError(404, "Este cadastro ainda não tem uma foto.");
    return new Response(new Uint8Array(result.foto), { headers: { ...SAFETY_HEADERS, "Content-Type": "image/jpeg", "Content-Disposition": 'inline; filename="foto-membro.jpg"' } });
  }
  requireMethod(request, "PUT");
  const rev = revision(request.headers.get("X-Revisao"));
  if (request.headers.get("Content-Type") !== "image/jpeg") throw new HttpError(415, "Escolha uma foto compatível.");
  const bytes = await readBytes(request, PHOTO_LIMIT);
  conferirJpeg(bytes);
  const result = await db.prepare("UPDATE membros SET foto=?,atualizado_em=?,revisao=revisao+1 WHERE id=? AND revisao=?")
    .bind(bytes.buffer, new Date().toISOString(), id, rev).run();
  await checkChange(db, id, result);
  return json(await member(db, id));
}

const SELECT_MODELO = "SELECT m.revisao,m.configuracao,m.pagina_frente,m.pagina_verso,m.pagina_verso2,m.frente,m.verso,m.verso2,f.tipo AS tipo_frente,v.tipo AS tipo_verso,v2.tipo AS tipo_verso2 FROM modelo_carteirinha m LEFT JOIN artes_carteirinha f ON f.chave=m.frente LEFT JOIN artes_carteirinha v ON v.chave=m.verso LEFT JOIN artes_carteirinha v2 ON v2.chave=m.verso2 WHERE m.id=1";
const CHAVE_ARTE = /^[0-9a-f]{64}$/;
const TAMANHO_BLOCO = 384 * 1024;

function modeloDaLinha(row) {
  if (!row) throw new HttpError(503, "A secretaria precisa aplicar a atualização do banco de carteirinhas.");
  return {
    revisao: row.revisao,
    config: row.revisao ? completarModelo(JSON.parse(row.configuracao)) : modeloInicial(),
    frente: row.frente ? { chave:row.frente, pagina:row.pagina_frente, tipo:row.tipo_frente } : null,
    verso: row.verso ? { chave:row.verso, pagina:row.pagina_verso, tipo:row.tipo_verso } : null,
    verso2: row.verso2 ? { chave:row.verso2, pagina:row.pagina_verso2, tipo:row.tipo_verso2 } : null
  };
}

function tipoDaArte(bytes) {
  if (bytes.length < 16) return "";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if ([137,80,78,71,13,10,26,10].every((v,i) => bytes[i] === v)) return "image/png";
  if (new TextDecoder().decode(bytes.slice(0,5)) === "%PDF-") return "application/pdf";
  return "";
}

function base64DeBloco(bytes) {
  let chars = "";
  for (let i=0;i<bytes.length;i+=8192) chars += String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(chars);
}

// Artes oficiais que vêm instaladas com o site; entram no banco na primeira abertura da tela de carteirinhas.
const ARTES_PADRAO = { frente: "/assets/impressao/arte/frente.png", verso: "/assets/impressao/arte/verso-ministerial.png", verso2: "/assets/impressao/arte/verso-demais.png" };
// Aumente ao trocar as artes oficiais: o site reinstala a arte e as posições na próxima abertura.
const VERSAO_ARTE_PADRAO = 4;
async function versaoArteInstalada(db) {
  try { return Number((await db.prepare("SELECT valor FROM configuracao WHERE chave='arte_padrao'").first())?.valor) || 0; }
  catch { return null; }
}
function comandosDaArte(db, chave, tipo, bytes, now) {
  const statements = [db.prepare("INSERT INTO artes_carteirinha(chave,tipo,tamanho,criada_em) VALUES(?,?,?,?) ON CONFLICT(chave) DO UPDATE SET criada_em=excluded.criada_em").bind(chave,tipo,bytes.length,now)];
  for (let i=0;i<bytes.length;i+=TAMANHO_BLOCO) {
    statements.push(db.prepare("INSERT OR IGNORE INTO partes_arte_carteirinha(arte,parte,conteudo) VALUES(?,?,?)").bind(chave,i/TAMANHO_BLOCO,base64DeBloco(bytes.subarray(i,i+TAMANHO_BLOCO))));
  }
  return statements;
}
async function instalarArtePadrao(db, env, url) {
  if (!env?.ASSETS) return;
  const now = Math.floor(Date.now()/1000), chaves = {}, statements = [];
  for (const [lado, caminho] of Object.entries(ARTES_PADRAO)) {
    const res = await env.ASSETS.fetch(new Request(new URL(caminho, url)));
    if (!res.ok) return;
    const bytes = new Uint8Array(await res.arrayBuffer());
    const tipo = tipoDaArte(bytes);
    if (!tipo) return;
    chaves[lado] = hex(await crypto.subtle.digest("SHA-256", bytes));
    statements.push(...comandosDaArte(db, chaves[lado], tipo, bytes, now));
  }
  statements.push(db.prepare("UPDATE modelo_carteirinha SET revisao=revisao+1,configuracao=?,frente=?,pagina_frente=1,verso=?,pagina_verso=1,verso2=?,pagina_verso2=1 WHERE id=1")
    .bind(JSON.stringify(modeloInicial()), chaves.frente, chaves.verso, chaves.verso2));
  statements.push(db.prepare("INSERT INTO configuracao(chave,valor) VALUES('arte_padrao',?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor").bind(String(VERSAO_ARTE_PADRAO)));
  // Artes antigas que ficaram sem uso saem do banco.
  statements.push(db.prepare("DELETE FROM artes_carteirinha WHERE NOT EXISTS (SELECT 1 FROM modelo_carteirinha WHERE frente=artes_carteirinha.chave OR verso=artes_carteirinha.chave OR verso2=artes_carteirinha.chave)"));
  await db.batch(statements);
}

async function receberArte(request, db) {
  requireMethod(request, "POST");
  const bytes = await readBytes(request, LIMITE_ARTE);
  const tipo = tipoDaArte(bytes);
  if (!tipo || request.headers.get("Content-Type") !== tipo) throw new HttpError(415, "Envie a arte em PDF, PNG ou JPEG.");
  const chave = hex(await crypto.subtle.digest("SHA-256", bytes));
  const now = Math.floor(Date.now()/1000);
  const cleanup = db.prepare("DELETE FROM artes_carteirinha WHERE criada_em < ? AND NOT EXISTS (SELECT 1 FROM modelo_carteirinha WHERE frente=artes_carteirinha.chave OR verso=artes_carteirinha.chave OR verso2=artes_carteirinha.chave)").bind(now-86400);
  await db.batch([cleanup, ...comandosDaArte(db, chave, tipo, bytes, now)]);
  return json({ chave, tipo, tamanho:bytes.length },201);
}

async function lerArte(request, db, chave) {
  requireMethod(request, "GET");
  if (!CHAVE_ARTE.test(chave)) throw new HttpError(404, "Arte indisponível.");
  const [metadata,parts] = await db.batch([
    db.prepare("SELECT tipo,tamanho FROM artes_carteirinha WHERE chave=?").bind(chave),
    db.prepare("SELECT conteudo FROM partes_arte_carteirinha WHERE arte=? ORDER BY parte").bind(chave)
  ]);
  const meta = metadata.results[0];
  if (!meta) throw new HttpError(404, "Arte indisponível. Carregue o arquivo novamente.");
  const bytes = new Uint8Array(meta.tamanho);
  let offset=0;
  for (const part of parts.results) {
    const decoded=atob(part.conteudo);
    for (let i=0;i<decoded.length;i++) bytes[offset++]=decoded.charCodeAt(i);
  }
  if (offset !== bytes.length) throw new Error("Arte incompleta");
  return new Response(bytes,{ headers:{ ...SAFETY_HEADERS,"Content-Type":meta.tipo,"Content-Disposition":"attachment" } });
}

async function confirmarLado(db, side) {
  if (!side || !CHAVE_ARTE.test(side.chave) || !Number.isSafeInteger(side.pagina) || side.pagina < 1 || side.pagina > 2) throw new HttpError(422, "Carregue a arte do lado indicado.");
  const meta = await db.prepare("SELECT tipo FROM artes_carteirinha WHERE chave=?").bind(side.chave).first();
  if (!meta || (meta.tipo !== "application/pdf" && side.pagina !== 1)) throw new HttpError(422, "A arte selecionada não está disponível para este lado.");
}

async function modeloDaSecretaria(request, db, env) {
  if (request.method === "GET") {
    let row = await db.prepare(SELECT_MODELO).first();
    const instalada = await versaoArteInstalada(db);
    if (!row.revisao || (instalada !== null && instalada < VERSAO_ARTE_PADRAO)) { await instalarArtePadrao(db, env, request.url); row = await db.prepare(SELECT_MODELO).first(); }
    return json(modeloDaLinha(row));
  }
  requireMethod(request, "PUT");
  const data = await readJson(request);
  if (!Number.isSafeInteger(data.revisao) || data.revisao<0) throw new HttpError(422, "Reabra o modelo antes de salvar.");
  try { conferirModelo(data.config, Boolean(data.verso || data.verso2)); }
  catch (error) { throw new HttpError(422,error.message); }
  await confirmarLado(db,data.frente);
  if (data.verso) await confirmarLado(db,data.verso);
  if (data.verso2) await confirmarLado(db,data.verso2);
  const [updated, saved] = await db.batch([
    db.prepare("UPDATE modelo_carteirinha SET revisao=revisao+1,configuracao=?,frente=?,pagina_frente=?,verso=?,pagina_verso=?,verso2=?,pagina_verso2=? WHERE id=1 AND revisao=?")
      .bind(JSON.stringify(data.config),data.frente.chave,data.frente.pagina,data.verso?.chave || null,data.verso?.pagina || 1,data.verso2?.chave || null,data.verso2?.pagina || 1,data.revisao),
    db.prepare(SELECT_MODELO)
  ]);
  if (!updated.meta.changes) throw new HttpError(409, "A arte foi alterada em outra sessão. Recarregue a página para abrir a versão salva.");
  return json(modeloDaLinha(saved.results[0]));
}

async function fichasParaImpressao(request, db) {
  requireMethod(request,"POST");
  const data = await readJson(request);
  const situacao = data.situacao || "";
  if (situacao && !Object.hasOwn(SITUACOES,situacao)) throw new HttpError(422, "Selecione uma situação válida.");
  const sql = "SELECT id,protocolo,nome,matricula,funcao,ano,telefone," + EXTRA_COLUMNS.join(",") + ",emissao,funcao_aprovada,revisao,foto IS NOT NULL AS tem_foto FROM membros" + (situacao ? " WHERE situacao=?" : "") + " ORDER BY nome_busca,ordem";
  const [model,records] = await db.batch([db.prepare(SELECT_MODELO),situacao ? db.prepare(sql).bind(situacao) : db.prepare(sql)]);
  const saved = modeloDaLinha(model.results[0]);
  if (!saved.frente) throw new HttpError(422, "Salve a arte definitiva para preparar o lote.");
  if (data.revisao !== saved.revisao) throw new HttpError(409, "O modelo foi atualizado. Recarregue a página antes de exportar.");
  const prontas=[], pendentes=[];
  const hoje = hojeSP();
  for (const ficha of records.results) {
    // Sem data de emissão registrada, a carteirinha sai com a data da impressão.
    ficha.emissao ||= hoje;
    const faltam = pendenciasDaFicha(saved.config.campos,ficha);
    if (!ficha.funcao_aprovada) faltam.push("Cargo confirmado pela secretaria");
    const verso = versoDaFuncao(ficha.funcao);
    if ((saved.verso || saved.verso2) && !saved[verso]) faltam.push(verso === "verso" ? "Arte do verso de Presbítero, Evangelista e Pastores" : "Arte do verso dos demais cargos");
    if (faltam.length) pendentes.push({ nome:ficha.nome,protocolo:ficha.protocolo,faltam });
    else {
      if (saved.config.campos.telefone.lado === "oculto") delete ficha.telefone;
      prontas.push(ficha);
    }
  }
  return json({ revisao:saved.revisao, prontas, pendentes });
}


function senhaValida(secret) {
  return typeof secret === "string" && secret.length >= 16 && secret.length <= 256;
}

// Usada quando o segredo SENHA_SECRETARIA não foi definido no painel do Cloudflare.
async function senhaDoBanco(db) {
  try {
    const row = await db.prepare("SELECT valor FROM configuracao WHERE chave='senha_secretaria'").first();
    return row?.valor;
  } catch {
    return undefined;
  }
}

async function handle(request, env, url) {
  methodOrigin(request, url);
  const db = env.MEMBROS_DB;
  let secret = env.SENHA_SECRETARIA;
  if (db && !senhaValida(secret)) secret = await senhaDoBanco(db);
  if (!db || typeof secret !== "string" || secret.length < 16 || secret.length > 256) throw new HttpError(503, "O cadastro está temporariamente indisponível. Tente novamente mais tarde.");
  const path = url.pathname;
  if (path === "/api/pronto") {
    requireMethod(request, "GET");
    await db.batch([
      db.prepare("SELECT id, revisao, foto FROM membros LIMIT 0"),
      db.prepare("SELECT chave FROM limites LIMIT 0"),
      db.prepare("SELECT chave FROM sessoes LIMIT 0"),
      db.prepare("SELECT revisao FROM modelo_carteirinha WHERE id=1")
    ]);
    return json({ pronto: true });
  }
  const key = await secretKey(secret);
  if (path === "/api/cadastros") return submit(request, db, key);
  if (path === "/api/secretaria/entrar") return signIn(request, db, secret, key);
  if (!path.startsWith("/api/secretaria/")) throw new HttpError(404, "Página não encontrada.");
  const session = await authorize(request, db, key);
  if (path === "/api/secretaria/carteirinhas/modelo") return modeloDaSecretaria(request,db,env);
  if (path === "/api/secretaria/carteirinhas/artes") return receberArte(request,db);
  if (path.startsWith("/api/secretaria/carteirinhas/artes/")) return lerArte(request,db,path.slice("/api/secretaria/carteirinhas/artes/".length));
  if (path === "/api/secretaria/carteirinhas/lote") return fichasParaImpressao(request,db);
  if (path === "/api/secretaria/sessao") {
    requireMethod(request, "GET");
    return json({ ok: true });
  }
  if (path === "/api/secretaria/sair") {
    requireMethod(request, "POST");
    await db.prepare("DELETE FROM sessoes WHERE chave=?").bind(session).run();
    return json({ ok: true }, 200, { "Set-Cookie": cookie("", 0) });
  }
  if (path === "/api/secretaria/lista") return listMembers(request, db);
  if (path === "/api/secretaria/fotos" || path.startsWith("/api/secretaria/fotos/")) return bancoDeFotos(request, db, path);
  if (path === "/api/secretaria/nomes") {
    // Lista curta de todos os membros, para ligar fotos e escolher carteirinhas pelo nome.
    requireMethod(request, "GET");
    const rows = await db.prepare("SELECT id,nome,funcao,protocolo,revisao,foto IS NOT NULL AS tem_foto FROM membros ORDER BY nome_busca,ordem").all();
    return json({ membros: rows.results });
  }
  if (path === "/api/secretaria/exportar") return exportMembers(request, db);
  const match = /^\/api\/secretaria\/membros\/([^/]+)(\/foto)?$/.exec(path);
  if (!match || !UUID.test(match[1])) throw new HttpError(404, "Página não encontrada.");
  const id = match[1];
  if (match[2]) return photo(request, db, id);
  if (request.method === "GET") return json(await member(db, id));
  if (request.method === "PATCH") return updateMember(request, db, id);
  if (request.method === "DELETE") {
    const data = await readJson(request);
    const result = await db.prepare("DELETE FROM membros WHERE id=? AND revisao=?").bind(id, revision(data.revisao)).run();
    await checkChange(db, id, result);
    return json({ ok: true });
  }
  throw new HttpError(405, "Método indisponível.", undefined, { Allow: "GET, PATCH, DELETE" });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    // Identifica a implantação atual; as páginas abertas comparam para avisar sobre atualização.
    if (url.pathname === "/api/versao") return json({ versao: env.CF_VERSION_METADATA?.id || "local" });
    try {
      return await handle(request, env, url);
    } catch (error) {
      if (error instanceof HttpError) return json({ erro: error.message, campos: error.fields }, error.status, error.headers);
      console.error("Falha interna no serviço de cadastros.");
      return json({ erro: "O serviço não pôde concluir esta operação. Tente novamente. Se o problema continuar, procure a secretaria." }, 503);
    }
  }
};

