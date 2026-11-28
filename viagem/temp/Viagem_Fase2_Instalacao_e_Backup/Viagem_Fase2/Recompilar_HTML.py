# Descrição geral: reincorpora módulos e estilos ao HTML após alterações manuais no código.
# Data de criação: 28/11/2026. Versão: 2.0.0. Copyright: Clayton Silva.
from pathlib import Path
from datetime import datetime
import re,shutil,hashlib
pasta=Path(__file__).resolve().parent
html=pasta/'Planejamento_Geral_Viagem.html'
texto=html.read_text(encoding='utf-8')
backup=pasta/'backups'/('antes_recompilar_'+datetime.now().strftime('%Y-%m-%d_%H-%M-%S-%f'))
backup.mkdir(parents=True,exist_ok=False)
shutil.copy2(html,backup/html.name)
assert hashlib.sha256(html.read_bytes()).digest()==hashlib.sha256((backup/html.name).read_bytes()).digest()
for nome,identificador,tipo in [('viagem_core.js','vxCoreScript','script'),('viagem_storage.js','vxStorageScript','script'),('viagem_execucao.js','vxExecutionScript','script'),('viagem_execucao.css','vxExecutionStyles','style')]:
 conteudo=(pasta/nome).read_text(encoding='utf-8')
 if tipo=='script':conteudo=conteudo.replace('</script','<\\/script')
 expressao='<'+tipo+' id="'+identificador+'">.*?</'+tipo+'>'
 texto,quantidade=re.subn(expressao,lambda _: '<'+tipo+' id="'+identificador+'">'+conteudo+'</'+tipo+'>',texto,flags=re.S)
 if quantidade!=1:raise ValueError('Bloco nao localizado de forma unica: '+identificador+'. O HTML anterior esta no backup.')
provisorio=pasta/'Planejamento_Geral_Viagem.html.tmp'
provisorio.write_text(texto,encoding='utf-8')
provisorio.replace(html)
print('HTML recompilado. Backup preservado em:',backup)
