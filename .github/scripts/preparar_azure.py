# Prepara a cópia publicada no Azure Static Web Apps (chamado pelo workflow). Os arquivos do repositório não mudam.
import json
import os
import re
import shutil
import sys
import subprocess
from pathlib import Path
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).parent))
import moldura_v2  # noqa: E402
import modelo_capitulo  # noqa: E402

# Leave space below the Azure Free quota for future updates.
target_bytes = 230 * 1024**2
pages_origin = "https://claytonjasilva.github.io"
output = Path("_azure_publish")
large_asset_types = {".pdf", ".ppt", ".pptx", ".mp4", ".webm", ".mov", ".zip"}
excluded_dirs = (".github/", "viagem/backups/", "viagem/temp/")

tracked = subprocess.check_output(["git", "ls-files", "-z"]).decode("utf-8")
files = {}
for name in tracked.split("\0"):
    if not name or name.startswith(excluded_dirs):
        continue
    path = Path(name)
    if path.is_file():
        files[path] = path.stat().st_size

if Path("index.html") not in files:
    raise SystemExit("Missing tracked index.html at the repository root.")

# Keep smaller downloads on Azure and redirect large files at their old URLs.
total_bytes = sum(files.values())
candidates = sorted(
    (path for path in files if path.suffix.lower() in large_asset_types),
    key=lambda path: (-files[path], path.as_posix()),
)
redirects = {}
for path in candidates:
    if total_bytes <= target_bytes:
        break
    url_path = "/" + path.as_posix()
    redirects[path] = {
        "route": url_path,
        "redirect": pages_origin + quote(url_path, safe="/"),
        "statusCode": 302,
    }
    total_bytes -= files[path]

source_config = Path("staticwebapp.config.json")
config = json.loads(source_config.read_text(encoding="utf-8")) if source_config in files else {}
config["routes"] = [*redirects.values(), *config.get("routes", [])]
config_text = json.dumps(config, ensure_ascii=False, separators=(",", ":"))
config_size = len(config_text.encode("utf-8"))
if config_size > 20 * 1024:
    raise SystemExit("Generated Azure routing config exceeds 20 KiB.")
if total_bytes + config_size > 250 * 1024**2:
    raise SystemExit("The Azure package still exceeds 250 MiB after offloading downloads.")

# Área do aluno: páginas de disciplina recebem o registro de tempo ativo e,
# se ligada, a trava de navegação (sempre ligada no ambiente de teste do PR).
publicas = ("index.html", "aluno/", "games/", "calendario-", "roteiro-nordeste/")
cfg_path = Path("aluno/config.json")
cfg = json.loads(cfg_path.read_text(encoding="utf-8")) if cfg_path.is_file() else {}
trava = os.environ.get("EVENTO") == "pull_request" or bool(cfg.get("trava_disciplinas_producao"))
insercao = ('<script src="/aluno/trava.js"></script>' if trava else "") + \
           '<script src="/aluno/rastreio.js" defer></script>'
abre_head = re.compile(r"<head[^>]*>", re.IGNORECASE)
# Identidade visual v1: as páginas de disciplina e capítulos recebem a folha da identidade e a
# moldura (mapa das cores antigas para os tokens), no tema escuro, sem alterar os arquivos.
# Páginas já no modelo de capítulo da identidade (meta pc-modelo) não recebem essa moldura antiga.
fecha_head = re.compile(r"</head>", re.IGNORECASE)
com_identidade_propria = ("professor/", "contato/", "sobre/", "privacidade/", "termos/", "arq.html", "sisdig.html", "gestao_projetos.html", "progLinear.html", "gaal.html", "aspectosregulatorios.html", "gestao_processos.html", "projeto_produto.html")
moldura = ('<link rel="stylesheet" href="/assets/identidade/identidade.css">'
           '<link rel="stylesheet" href="/assets/identidade/moldura.css">'
           '<script>document.documentElement.setAttribute("data-theme","dark")</script>')
emolduradas = 0
molduras_v2 = 0
barras = 0
datadas = 0
capitulos_ajustados = 0
figuras_embutidas = 0
datas = moldura_v2.datas_git()
sumarios = moldura_v2.sumarios(files)
from datetime import datetime, timedelta, timezone  # noqa: E402
hoje = (datetime.now(timezone.utc) - timedelta(hours=3)).strftime("%d/%m/%Y")
marcadas = 0
links_corrigidos = 0

output.mkdir()
for path in files.keys() - redirects.keys():
    destination = output / path
    destination.parent.mkdir(parents=True, exist_ok=True)
    nome = path.as_posix()
    if path.suffix.lower() == ".html":
        texto = path.read_text(encoding="utf-8", errors="surrogateescape")
        # Links antigos com o endereço completo do GitHub Pages passam a apontar para o
        # próprio site, para o aluno não sair do domínio oficial sem perceber. Os arquivos
        # grandes continuam acessíveis: o Azure os redireciona ao GitHub Pages.
        novo, n1 = re.subn(r"https?://claytonjasilva\.github\.io(?=/)", "", texto, flags=re.I)
        novo, n2 = re.subn(r"https?://claytonjasilva\.github\.io(?![\w./-])", "/", novo, flags=re.I)
        links_corrigidos += n1 + n2
        # Data por documento: último envio deste arquivo (carimbo e rodapé), sem digitar à mão.
        data = datas.get(nome)
        if data:
            novo, n = moldura_v2.datar(novo, data)
            datadas += 1 if n else 0
        if not nome.startswith(publicas):
            novo, n = abre_head.subn(lambda m: m.group(0) + insercao, novo, count=1)
            marcadas += n
            pasta = nome.split("/")[0]
            modelo = "/" in nome and pasta in moldura_v2.PASTAS and modelo_capitulo.e_modelo(novo)
            if modelo:
                # Capítulos no modelo da identidade: links do site, tema padrão e figuras SVG de SD embutidas.
                novo, n = modelo_capitulo.normalizar(novo)
                capitulos_ajustados += 1 if n else 0
                novo, n = modelo_capitulo.embutir_svgs(nome, novo)
                figuras_embutidas += n
            if not nome.startswith(com_identidade_propria) and not modelo:
                novo, n = fecha_head.subn(lambda m: moldura + m.group(0), novo, count=1)
                emolduradas += n
            pasta = nome.split("/")[0]
            if "/" in nome and pasta in moldura_v2.PASTAS:
                novo, info = moldura_v2.aplicar(nome, novo, data or hoje, sumarios.get(pasta, []))
                if info:
                    molduras_v2 += 1
                    barras += 1 if info["barra"] else 0
        if novo != texto:
            destination.write_text(novo, encoding="utf-8", errors="surrogateescape")
            continue
    shutil.copyfile(path, destination)
(output / source_config).write_text(config_text, encoding="utf-8")
print(f"Azure package: {(total_bytes + config_size) / 1024**2:.1f} MiB")
print(f"Downloads redirected to GitHub Pages: {len(redirects)}")
print(f"Páginas de disciplina marcadas: {marcadas} (trava de navegação: {'ligada' if trava else 'desligada'})")
print(f"Links para claytonjasilva.github.io trocados pelo site oficial: {links_corrigidos}")
print(f"Páginas com a moldura da identidade visual: {emolduradas}")
print(f"Moldura v2 (cabeçalho, carimbo, sumário, navegação e rodapé): {molduras_v2} páginas; barra antiga mantida sem fixar: {barras}")
print(f"Páginas com data de atualização por documento: {datadas}")
print(f"Capítulos no modelo com links/tema ajustados: {capitulos_ajustados}; figuras SVG de SD embutidas: {figuras_embutidas}")
