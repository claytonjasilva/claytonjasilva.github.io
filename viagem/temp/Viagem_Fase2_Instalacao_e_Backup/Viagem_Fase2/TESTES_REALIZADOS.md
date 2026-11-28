# Verificações da fase 2
Versão 2.0.0 de 28/11/2026.

- Regras de orçamento e consumo, inclusive abastecimentos parciais entre tanques cheios.
- Linha de base preservada em alterações de cidade, datas, inserção e exclusão de paradas.
- Datas subsequentes mantidas ou deslocadas; distâncias afetadas marcadas como pendentes.
- Impedimento de alteração de trechos concluídos e de chegada fora de sequência.
- Registros reais separados dos de teste; reinício e recuperação do teste sem atingir a viagem real.
- Abastecimento, despesa com foto, edição, exclusão e restauração de registro.
- Backup JSON com comprovantes, importação validada, rejeição de modo incompatível e de valores inválidos.
- Persistência após recarregar e fechar/reabrir o navegador.
- Reabertura e registro sem internet após a preparação do cache da página.
- Exportação CSV e relatório HTML; proteção de campos textuais que poderiam virar fórmulas no Excel.
- Simulação de falha de armazenamento: não há confirmação falsa de salvamento.
- Conflito entre abas: revisão antiga não sobrescreve uma revisão nova silenciosamente.
- Consulta de rotas com respostas reproduzíveis dos serviços, mantendo a linha de base.
- Navegador real em larguras entre 320 e 1.440 pixels, sem rolagem horizontal da página ou erros JavaScript.
- Inspeção visual dos formulários e da prévia de ajustes no celular.
- Preservação literal do calendário e dos dados incorporados dos 17 mapas anteriores.
- Comparação byte a byte do backup da fase 1 com o HTML recebido.

O instalador PowerShell foi preparado e revisado neste ambiente. A instalação na pasta Windows será executada no computador do usuário; essa pasta não está montada nesta sessão.
