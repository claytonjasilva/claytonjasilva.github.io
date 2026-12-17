# Moldura v2 das páginas internas e data de atualização por documento (identidade visual v1.1, 16/12/2026).
# Usado na publicação (preparar_azure.py): NENHUM arquivo do repositório é alterado; só a cópia publicada.
#  - Data por documento: o carimbo (ATUALIZADO) e o rodapé recebem a data do último envio do arquivo (git).
#  - Páginas internas das disciplinas ainda no formato antigo ganham cabeçalho do site, trilha, carimbo,
#    sumário "Capítulos da disciplina", navegação anterior/próximo e rodapé. A barra antiga da página
#    continua (tem atalhos e links do próprio conteúdo), apenas deixa de ficar presa ao topo.
#  - Conferência: tirando os trechos inseridos, a página publicada é idêntica ao arquivo original.
import html
import os
import re
import subprocess
from html.parser import HTMLParser
from pathlib import Path

PASTAS = {
    "arq_aulas": ("Arquitetura de Computadores", "arq.html"),
    "progArduino_aulas": ("Arquitetura de Computadores", "arq.html"),
    "sisdig_aulas": ("Sistemas Digitais", "sisdig.html"),
    "gaal": ("Geometria Analítica e Álgebra Linear", "gaal.html"),
    "gestao_projetos_aulas": ("Gestão de Projetos", "gestao_projetos.html"),
    "gestao_processos_aulas": ("Gestão de Processos", "gestao_processos.html"),
    "projeto-produto-aulas": ("Projeto de Produto", "projeto_produto.html"),
    "progLinear": ("Programação Linear Aplicada", "progLinear.html"),
    "regulacao_telecom": ("Aspectos Regulatórios de Telecomunicações", "aspectosregulatorios.html"),
}
# Aplicativos, jogos, questionários e apresentações em slides: têm navegação própria de página inteira.
FORA = {
    "arq_aulas/notebookLM/flashcard_1.html", "arq_aulas/simulador_ias/index.html",
    "gaal/jogo_pista_corrida.html", "sisdig_aulas/quiz.html", "progLinear/AHP.html",
    "gestao_projetos_aulas/maturidade/pratica4_questionario-aplicacao.html",
    "gestao_projetos_aulas/pratica4_questionario-aplicacao.html",
    "gestao_projetos_aulas/requisitos/index.html", "gestao_projetos_aulas/scrum_game/index.html",
    "regulacao_telecom/sessao1_aspectos_regulatorios.html", "regulacao_telecom/sessao2_aspectos_regulatorios.html",
    "regulacao_telecom/sessao3_aspectos_regulatorios.html",
}
CSS = '<link rel="stylesheet" href="/assets/identidade/moldura-v2.css">'
ATRIB = " data-mv2-barra"
esc = lambda t: html.escape(str(t), quote=True)


def datas_git():
    """Data (dd/mm/aaaa, horário de Brasília) do último commit de cada arquivo."""
    env = dict(os.environ, TZ="America/Sao_Paulo")
    saida = subprocess.check_output(
        ["git", "log", "--format=%x01%cd", "--date=format-local:%d/%m/%Y", "--name-only", "--no-renames"],
        env=env).decode("utf-8", "surrogateescape")
    datas, atual = {}, None
    for linha in saida.splitlines():
        if linha.startswith("\x01"):
            atual = linha[1:].strip()
        elif linha.strip() and atual:
            datas.setdefault(linha.strip(), atual)
    return datas


def semestre(data):
    d, m, a = data.split("/")
    return f"{a}.{1 if int(m) <= 6 else 2}"


# ---------- leitura das páginas ----------
class Ancoras(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.lista, self._a, self._t = [], None, []

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self._a, self._t = dict(attrs).get("href"), []

    def handle_data(self, d):
        if self._a is not None:
            self._t.append(d)

    def handle_endtag(self, tag):
        if tag == "a" and self._a is not None:
            self.lista.append((self._a, re.sub(r"\s+", " ", "".join(self._t)).strip()))
            self._a = None


class PrimeiroFilho(HTMLParser):
    """Posição (linha, coluna) da tag <body> e do primeiro elemento dentro dela que não seja script/style."""
    VAZIAS = {"br", "img", "input", "meta", "link", "hr", "source", "wbr"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.body = None
        self.filhos = []          # (tag, attrs, pos) dos filhos diretos do body
        self._prof = None

    def handle_starttag(self, tag, attrs):
        if tag == "body" and self.body is None:
            self.body, self._prof = self.getpos(), 0
            return
        if self._prof is None:
            return
        if self._prof == 0 and tag not in ("script", "style", "noscript", "a") and len(self.filhos) < 3:
            self.filhos.append((tag, dict(attrs), self.getpos()))
        if tag not in self.VAZIAS:
            self._prof += 1

    def handle_endtag(self, tag):
        if self._prof is not None and tag not in self.VAZIAS and tag != "body":
            self._prof = max(0, self._prof - 1)


def titulo_da(texto):
    m = re.search(r"<title[^>]*>(.*?)</title>", texto, re.S | re.I)
    return html.unescape(re.sub(r"\s+", " ", m.group(1))).strip() if m else ""


def documento_de(titulo, nome):
    t = titulo.split(" | ")[0]
    for sep in (" — ", " · ", " – ", " - "):
        if sep in t:
            t = t.split(sep)[0]
            break
    t = t.strip() or Path(nome).stem
    return t if len(t) <= 40 else t[:39] + "…"


def nome_curto(titulo):
    t = titulo.split(" | ")[0]
    for sep in (" — ", " · ", " – "):
        if sep in t:
            partes = t.split(sep)
            if re.match(r"^(Cap(\.|ítulo)?|Unidade|Prática|Sessão|Anexo)\s*\d", partes[0], re.I) and len(partes) > 1:
                return partes[1].strip()
            return partes[0].strip()
    return t.strip()


GENERICO = re.compile(r"^(ver|abrir|iniciar|consultar|acessar)\b|→\s*$|^Prática \d+\s*→?$", re.I)


def grupo_de(nome):
    base = Path(nome).name.lower()
    if re.match(r"^(cap\d+|unidade\d+|progarduino_cap\d+|sessao\d)", base):
        return "Capítulos"
    if "pratica" in base:
        return "Práticas"
    return "Materiais"


def sumarios(arquivos):
    """Por pasta: lista ordenada [(caminho, título, grupo)] a partir da página da disciplina."""
    res = {}
    for pasta, (_, pagina) in PASTAS.items():
        p = Path(pagina)
        if p not in arquivos:
            continue
        an = Ancoras()
        an.feed(p.read_text(encoding="utf-8", errors="replace"))
        itens, vistos = [], set()
        for href, texto in an.lista:
            if not href:
                continue
            h = re.sub(r"^https?://[^/]+/", "/", href).split("#")[0].split("?")[0].lstrip("/")
            if not h.startswith(pasta + "/") or not h.endswith(".html") or h in vistos or h in FORA:
                continue
            if Path(h) not in arquivos:
                continue
            vistos.add(h)
            tit = texto if texto and not GENERICO.search(texto) else nome_curto(titulo_da(Path(h).read_text(encoding="utf-8", errors="replace")))
            itens.append((h, tit[:80], grupo_de(h)))
        res[pasta] = itens
    return res


# ---------- montagem ----------
def montar(nome, texto, data, sumario):
    pasta = nome.split("/")[0]
    disciplina, pagina = PASTAS[pasta]
    titulo = titulo_da(texto)
    doc = documento_de(titulo, nome)
    grupos = {}
    for h, t, g in sumario:
        grupos.setdefault(g, []).append((h, t))
    blocos = []
    for g in ("Capítulos", "Práticas", "Materiais"):
        if g in grupos:
            atual = ' aria-current="page"'
            lis = "".join(f'<li><a href="/{esc(h)}"{atual if h == nome else ""}>{esc(t)}</a></li>' for h, t in grupos[g])
            blocos.append(f'<div class="mv2-grupo"><b>{g}</b><ol>{lis}</ol></div>')
    sum_html = (f'<details class="mv2-sumario"><summary>Capítulos da disciplina</summary>'
                f'<div class="mv2-grupos">{"".join(blocos)}</div></details>') if blocos else ""
    topo = (
        '<div id="mv2-topo" class="mv2">'
        '<div class="mv2-barra" role="banner"><div class="mv2-in">'
        '<a class="mv2-marca" href="/" aria-label="Prof. Clayton Silva — Início"><span class="mv2-mono">CS</span><span>Prof. Clayton Silva</span></a>'
        '<div class="mv2-nav" role="navigation" aria-label="Site"><a href="/#disciplinas">Disciplinas</a><a href="/sobre/">Sobre</a>'
        '<a href="/contato/">Contato</a><a class="mv2-aluno" href="/aluno/">Área do aluno</a></div></div></div>'
        '<div class="mv2-id"><div class="mv2-in">'
        f'<div class="mv2-trilha"><a href="/">Início</a> / <a href="/{esc(pagina)}">{esc(disciplina)}</a> / <span>{esc(doc)}</span></div>'
        '<dl class="mv2-carimbo">'
        f'<div><dt>Disciplina</dt><dd>{esc(disciplina)}</dd></div><div><dt>Documento</dt><dd>{esc(doc)}</dd></div>'
        f'<div><dt>Revisão</dt><dd class="mv2-rev">{semestre(data)}</dd></div><div><dt>Atualizado</dt><dd>{data}</dd></div></dl>'
        f'{sum_html}</div></div></div>')
    pager = ""
    for g, lista in grupos.items():
        caminhos = [h for h, _ in lista]
        if nome in caminhos:
            i = caminhos.index(nome)
            ant = lista[i - 1] if i > 0 else None
            prox = lista[i + 1] if i + 1 < len(lista) else None
            # A página já tem navegação própria para o vizinho? Então não repete.
            hrefs = set(re.findall(r'href\s*=\s*["\']([^"\'#?]+)', texto))
            tem = lambda alvo: alvo and any(h.rstrip("/").endswith(Path(alvo[0]).name) for h in hrefs)
            if tem(ant) or tem(prox):
                break
            partes = []
            if ant:
                partes.append(f'<a class="mv2-ant" href="/{esc(ant[0])}"><small>← Anterior</small><b>{esc(ant[1])}</b></a>')
            if prox:
                partes.append(f'<a class="mv2-prox" href="/{esc(prox[0])}"><small>Próximo →</small><b>{esc(prox[1])}</b></a>')
            if partes:
                pager = f'<div class="mv2-in"><div class="mv2-pager" role="navigation" aria-label="Navegação entre capítulos">{"".join(partes)}</div></div>'
            break
    rodape = (
        f'<div id="mv2-rodape" class="mv2">{pager}<div class="mv2-pe" role="contentinfo"><div class="mv2-in">'
        '<span><b>Prof. Clayton J A Silva</b> · <a href="/contato/">Contato</a> · <a href="/aluno/">Área do aluno</a> · '
        '<a href="/privacidade/">Privacidade</a></span>'
        f'<span>Atualizado em {data} · © Prof. Clayton Silva</span></div></div></div>')
    return topo, rodape


def aplicar(nome, texto, data, sumario):
    """Devolve (novo_texto, info) ou (texto, None) se a página não recebe a moldura."""
    if nome in FORA or "pc-header" in texto:
        return texto, None
    pf = PrimeiroFilho()
    try:
        pf.feed(texto)
    except Exception:
        return texto, None
    if pf.body is None:
        return texto, None
    desloc = [0]                                   # HTMLParser conta linhas só por "\n"
    for l in texto.split("\n"):
        desloc.append(desloc[-1] + len(l) + 1)
    pos = lambda lc: desloc[lc[0] - 1] + lc[1]
    ini_body = pos(pf.body)
    fim_body = texto.index(">", ini_body) + 1
    fecha = texto.lower().rfind("</body>")
    if fecha < fim_body:
        return texto, None
    topo, rodape = montar(nome, texto, data, sumario)
    # Barra antiga: primeiro filho do body que seja nav, header ou div.topbar (depois de uma barra de progresso)
    barra = None
    for tag, attrs, p in pf.filhos:
        cls = attrs.get("class", "") or ""
        if tag in ("nav", "header") or (tag == "div" and "topbar" in cls):
            barra = pos(p)
            break
        if not (tag == "div" and "progress" in cls):
            break
    novo = texto
    insercoes = [(fecha, rodape), (fim_body, topo)]
    if barra is not None:
        fim_tag = texto.index(">", barra)
        if texto[fim_tag - 1] == "/":
            fim_tag -= 1
        insercoes.append((fim_tag, ATRIB))
    for p, s in sorted(insercoes, key=lambda x: -x[0]):
        novo = novo[:p] + s + novo[p:]
    novo = re.sub(r"</head>", lambda m: CSS + m.group(0), novo, count=1, flags=re.I)
    # Conferência: tirando o que foi inserido, a página é idêntica à original
    volta = novo.replace(topo, "", 1).replace(rodape, "", 1).replace(CSS, "", 1)
    if barra is not None:
        volta = volta.replace(ATRIB, "", 1)
    if volta != texto:
        raise SystemExit(f"Moldura v2 alterou o conteúdo de {nome}; publicação interrompida.")
    return novo, {"barra": barra is not None}


DATA_CARIMBO = re.compile(r"(<dt>\s*Atualizado\s*</dt>\s*<dd[^>]*>)\s*\d{2}/\d{2}/\d{4}\s*(</dd>)", re.I)
DATA_RODAPE = re.compile(r"(Atualizado em )\d{2}/\d{2}/\d{4}")


def datar(texto, data):
    """Data por documento nas páginas que já têm carimbo ou rodapé próprios."""
    novo, n1 = DATA_CARIMBO.subn(lambda m: m.group(1) + data + m.group(2), texto)
    novo, n2 = DATA_RODAPE.subn(lambda m: m.group(1) + data, novo)
    return novo, n1 + n2
