// Aviso por e-mail ao professor quando chega mensagem nova no site.
// Usa o Azure Communication Services (Email), na assinatura do próprio professor.
// Configuração (variáveis do Static Web Apps):
//   ACS_EMAIL_CONEXAO  — cadeia de conexão do recurso Communication Services
//   ACS_EMAIL_REMETENTE — endereço remetente do domínio do Azure (ex.: DoNotReply@xxxx.azurecomm.net)
//   AVISO_EMAIL         — destinatário(s), separados por vírgula
// Sem configuração, ou se o envio falhar, nada quebra: a mensagem continua gravada no painel.
const SITE = 'https://www.professorclaytonsilva.com.br';
let cliente = null;

function obterCliente() {
  if (cliente) return cliente;
  const conexao = process.env.ACS_EMAIL_CONEXAO;
  if (!conexao) return null;
  const { EmailClient } = require('@azure/communication-email');
  cliente = new EmailClient(conexao);
  return cliente;
}

const esc = (t) => String(t || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * Envia o aviso sem atrasar a resposta ao usuário por mais de alguns segundos.
 * @param {object} m { tipo, de, assunto, texto }
 */
async function avisarProfessor(m, context) {
  try {
    const c = obterCliente();
    const remetente = process.env.ACS_EMAIL_REMETENTE;
    const destinos = String(process.env.AVISO_EMAIL || '').split(',').map((e) => e.trim()).filter(Boolean);
    if (!c || !remetente || !destinos.length) return;
    const trecho = String(m.texto || '').slice(0, 600);
    const titulo = `[Site] ${m.tipo}${m.assunto ? ': ' + m.assunto : ''}`.slice(0, 180);
    const texto = `${m.tipo}\nDe: ${m.de}\n${m.assunto ? 'Assunto: ' + m.assunto + '\n' : ''}\n${trecho}\n\nResponder pelo painel: ${SITE}/professor/`;
    const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1b2433">
<p style="margin:0 0 8px"><strong>${esc(m.tipo)}</strong></p>
<p style="margin:0 0 4px">De: ${esc(m.de)}</p>
${m.assunto ? `<p style="margin:0 0 4px">Assunto: ${esc(m.assunto)}</p>` : ''}
<blockquote style="margin:12px 0;padding:8px 12px;border-left:3px solid #4a6fa5;white-space:pre-wrap">${esc(trecho)}</blockquote>
<p><a href="${SITE}/professor/">Abrir o painel do professor</a></p>
<p style="color:#667;font-size:12px">Aviso automático do site. Não responda a este e-mail.</p></div>`;
    const envio = c.beginSend({
      senderAddress: remetente,
      recipients: { to: destinos.map((address) => ({ address })) },
      content: { subject: titulo, plainText: texto, html },
    });
    // Só espera o pedido ser aceito pelo serviço (não a entrega), com limite de 8 s.
    await Promise.race([envio, new Promise((r) => setTimeout(r, 8000))]);
  } catch (err) {
    if (context && context.warn) context.warn('Aviso por e-mail não enviado:', err && err.message);
  }
}

module.exports = { avisarProfessor };
