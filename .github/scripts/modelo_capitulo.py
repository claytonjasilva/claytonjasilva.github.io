# Capítulos no modelo da identidade visual (Projeto de Produto, GAAL, ARQ, SD e PL): ajustes feitos só na
# publicação, sem alterar os arquivos do repositório.
#  - Links do cabeçalho e do rodapé que apontavam para endereços inexistentes passam aos endereços do site.
#  - O tema padrão é o escuro (como nas demais páginas de disciplina); a escolha do aluno é mantida.
#  - Figuras SVG externas de Sistemas Digitais (assets/img/sisdig) são embutidas na página, para que as
#    cores sigam o tema claro ou escuro pelos tokens da identidade (capitulo.css). O desenho não muda.
import html
import re
from pathlib import Path

LINKS = [
    ('<a href="/#sobre">Sobre</a>', '<a href="/sobre/">Sobre</a>'),
    ('<a href="/#publicacoes">Publicações</a>', ''),
    ('<a href="/#contato">Contato</a>', '<a href="/contato/">Contato</a>'),
    ('href="/area-aluno.html"', 'href="/aluno/"'),
    ('href="/privacidade.html"', 'href="/privacidade/"'),
    ('<a href="https://buscatextual.cnpq.br/buscatextual/busca.do">Lattes — buscar currículo</a>',
     '<a href="https://lattes.cnpq.br/1076393689198701" target="_blank" rel="noopener noreferrer">Currículo Lattes</a>'),
    ('<a href="https://www.linkedin.com/search/results/people/?keywords=Clayton%20Silva">LinkedIn — buscar perfil</a>',
     '<a href="https://www.linkedin.com/in/clayton-jones-alves-da-silva-4323b933/" target="_blank" rel="noopener noreferrer">LinkedIn</a>'),
    ("localStorage.getItem('pc-theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')",
     "localStorage.getItem('pc-theme')||'dark'"),
]


def e_modelo(texto):
    return 'class="pc-header"' in texto and 'class="pg-prose"' in texto


def normalizar(texto):
    n = 0
    for velho, novo in LINKS:
        if velho in texto:
            texto = texto.replace(velho, novo)
            n += 1
    return texto, n


_IMG = re.compile(r'<img\b[^>]*?\bsrc="([^"]*assets/img/sisdig/[^"]+\.svg)"[^>]*>', re.I)


def embutir_svgs(nome, texto, raiz=Path(".")):
    """Troca <img src=".../assets/img/sisdig/x.svg"> pelo próprio SVG, com o texto alternativo como rótulo."""
    pasta = Path(nome).parent
    n = 0

    def troca(m):
        nonlocal n
        tag, src = m.group(0), m.group(1)
        alvo = (raiz / pasta / src).resolve() if not src.startswith("/") else (raiz / src.lstrip("/")).resolve()
        try:
            svg = alvo.read_text(encoding="utf-8")
        except OSError:
            return tag
        svg = re.sub(r"<\?xml.*?\?>|<!DOCTYPE[^>]*>", "", svg, flags=re.S).strip()
        alt = re.search(r'\balt="([^"]*)"', tag)
        rotulo = alt.group(1) if alt else ""
        svg = re.sub(r"<svg\b", f'<svg role="img" aria-label="{rotulo}" class="pc-svg-figura"', svg, count=1)
        n += 1
        return svg

    return _IMG.sub(troca, texto), n
