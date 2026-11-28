# Viagem de moto Fase 2
Versão 2.0.0 de 28/11/2026.

## Instalação na pasta do Windows
1. Extraia todo o ZIP numa pasta temporária, por exemplo na Área de Trabalho. Evite extrair diretamente sobre os arquivos antigos antes do backup.
2. Execute `Instalar_Fase2.cmd`. O destino padrão é `C:\Users\ASUS\OneDrive\Arquivo_pessoal\GitHub\claytonjasilva.github.io\viagem`.
3. O instalador verifica os arquivos, cria um backup datado de cada alvo existente e somente depois copia a fase 2. Não apaga backups anteriores. Também mantém a cópia exata da fase 1 em `backups`.
4. Faça commit e push pelo seu fluxo habitual. O instalador não publica no GitHub.
5. Abra `https://claytonjasilva.github.io/viagem/Planejamento_Geral_Viagem.html` com internet uma vez. Aguarde “Pronto para consulta offline neste aparelho”.

Se quiser outro destino, execute o PowerShell com `-Destino 'C:\outra\pasta'`.
Também é possível copiar manualmente o HTML e `viagem-sw.js`, preservando primeiro o HTML antigo. Os módulos JS/CSS são fornecidos separadamente para manutenção, mas já estão incorporados ao HTML: o arquivo principal continua abrindo sozinho.

## O que permanece
Roteiro, datas, Japaratinga, os 17 mapas e orçamento de R$ 34.000. Linha de base original separada da programação atual e do realizado. O backup da fase 1 foi comparado byte a byte com o HTML anterior.

## Primeiro teste
Em “Acompanhar execução”, escolha “Modo de teste”. Experimente abastecimentos, despesas e chegadas. Esse modo possui registros próprios; não altera os dados da viagem real. Use “Reiniciar o teste” para recomeçar, preservando uma cópia interna do teste anterior. Volte para “Viagem real” quando terminar. A viagem real somente começa ao confirmar “Iniciar viagem real”.

## Uso diário
- Abastecer: valor e litros. Hodômetro e tanque cheio permitem medir consumo. Abastecimentos parciais entre dois tanques cheios entram no cálculo.
- Registrar despesa: categoria e valor; cidade, data e trecho vêm preenchidos e podem ser corrigidos. Observação e comprovante em imagem são opcionais.
- Concluir trecho: registra chegada. A quilometragem real só é calculada com hodômetros de saída e chegada. A opção “Registrar saída do trecho” guarda previamente o horário e o hodômetro.
- Valores monetários aceitam vírgula ou ponto decimal; o armazenamento usa centavos inteiros.
- Despesas podem ser editadas, excluídas e restauradas pelo histórico. Uma refeição é registrada uma única vez, em alimentação básica ou bares/restaurantes.

## Ajustes na viagem
Na programação atual, altere cidade/UF/data, insira uma parada ou exclua uma parada futura. Veja a prévia antes de aplicar. Datas podem manter as etapas posteriores ou deslocá-las. Trechos concluídos não são alterados.
Ao trocar cidade, as distâncias afetadas ficam pendentes. É possível informar o km manualmente ou usar “Calcular distâncias pendentes” com internet. A consulta é de centro a centro e não verifica pavimentação nem hospedagens. Confira a nova rota no Maps. Os 17 mapas da seção original continuam representando a linha de base.
A previsão financeira atual usa permanências, diárias informadas, estadias familiares e média de combustível da linha de base. Ela não é cotação de hotel. Se faltar uma distância, o total atual permanece “A calcular”. A linha de base e o orçamento original não são sobrescritos.

## Dados e backups
- Dados ficam no navegador e aparelho utilizados, em IndexedDB. Não há conta, nuvem ou sincronização automática entre aparelhos.
- Há até cinco cópias internas recentes por modo, gravadas antes das alterações. Elas também são perdidas se o armazenamento do navegador for apagado.
- Use “Exportar backup” ao final de cada dia. O JSON inclui a linha de base, programação atual, despesas, comprovantes, chegadas e histórico. Guarde uma cópia fora do navegador.
- Para transferir de aparelho, abra a mesma aplicação no outro aparelho e restaure o JSON no modo correspondente (teste ou real). A restauração pede confirmação e preserva o estado anterior numa cópia interna.
- Um backup de teste não substitui a viagem real. Arquivos incompatíveis são rejeitados antes da gravação.
- O endereço do site importa: dados de um HTML aberto como arquivo local não aparecem automaticamente na versão publicada, e vice-versa. Use exportar/restaurar para transferir.
- A aplicação só confirma salvamento após a transação terminar. Se o navegador recusar armazenamento, aparece uma mensagem e não se afirma que os dados foram salvos.

## Offline
O HTML contém os estilos, módulos, mapas e a linha de base, podendo ser consultado como arquivo local. Para reabrir pelo GitHub Pages sem internet, publique também `viagem-sw.js` e visite a página online antes da viagem. O cache intercepta apenas os arquivos desta aplicação, sem alterar as outras páginas da pasta. Cálculo de novas rotas e detalhe online dos mapas exigem internet.

## Relatórios
“Relatório” gera um HTML com comparação por categoria e trecho, despesas e histórico de ajustes. Pode ser aberto e impresso/salvo em PDF. “Exportar despesas CSV” abre no Excel. O relatório não incorpora fotos; elas ficam no backup JSON. A viagem é marcada como concluída após a chegada ao último trecho; despesas ainda podem ser completadas ou corrigidas.

## Arquivos
- `Planejamento_Geral_Viagem.html`: arquivo principal independente, com o planejamento preservado e a execução.
- `viagem-sw.js`: cache offline da página publicada.
- `viagem_core.js`: regras de negócio reutilizáveis.
- `viagem_storage.js`: armazenamento transacional e cópias recentes.
- `viagem_execucao.js`: interface e registros rápidos.
- `viagem_execucao.css`: apresentação da fase 2.
- `linha_base.json`: referência legível da linha de base incorporada.
- `backups/Planejamento_Geral_Viagem_BACKUP_2026-11-28_Fase1.html`: backup exato da versão anterior.

Fontes técnicas consultadas: documentação oficial Mozilla sobre IndexedDB e service workers. Dados cartográficos e preços mantêm as fontes e datas indicadas no planejamento original.

## Manutenção dos módulos
O HTML distribuído é independente: os módulos já estão incorporados. Se editar os arquivos JS/CSS separados, execute `python Recompilar_HTML.py` antes de instalar/publicar. Esse comando também preserva o HTML anterior em um backup datado. O instalador não depende de Python; o comando é apenas para manutenção do código.
