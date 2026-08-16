const { default: makeWASocket, DisconnectReason, initAuthCreds } = require('@whiskeysockets/baileys');
const { createClient } = require('@supabase/supabase-js');
const pino = require('pino');

const supabase = createClient('https://lvdhbzjksspozeionbyg.supabase.co', 'sb_secret_LrKrvCwYyjXtaR6seHAytA_0AP9VsOZ');

// --- Lógica de Autenticação Supabase Atualizada ---
const useSupabaseAuthState = async (sessionId) => {
    const writeData = async (data, id) => {
        const jsonString = JSON.stringify(data, (k, v) => Buffer.isBuffer(v) ? { type: 'Buffer', data: v.toString('base64') } : v);
        await supabase.from('whatsapp_sessions').upsert({ key: `${sessionId}:${id}`, value: JSON.parse(jsonString) });
    };

    const readData = async (id) => {
        try {
            const { data } = await supabase.from('whatsapp_sessions').select('value').eq('key', `${sessionId}:${id}`).single();
            if (!data) return null;
            return JSON.parse(JSON.stringify(data.value), (k, v) => (v !== null && typeof v === 'object' && v.type === 'Buffer') ? Buffer.from(v.data, 'base64') : v);
        } catch { return null; }
    };

    const removeData = async (id) => {
        await supabase.from('whatsapp_sessions').delete().eq('key', `${sessionId}:${id}`);
    };

    let creds = await readData('creds');
    if (!creds) creds = initAuthCreds();

    const state = {
        creds,
        keys: {
            get: async (type, ids) => {
                const data = {};
                for (const id of ids) {
                    let value = await readData(`${type}-${id}`);
                    data[id] = value;
                }
                return data;
            },
            set: async (data) => {
                const tasks = [];
                for (const category of Object.keys(data)) {
                    for (const id of Object.keys(data[category])) {
                        const value = data[category][id];
                        const key = `${category}-${id}`;
                        if (value) tasks.push(writeData(value, key));
                        else tasks.push(removeData(key));
                    }
                }
                await Promise.all(tasks);
            }
        }
    };

    return { state, saveCreds: async () => await writeData(state.creds, 'creds') };
};

const sessoesAdmin = {};

async function startBot() {
    console.log("🤖 ROBÔ LIGADO COM SUCESSO ✅");
    
    // Inicialização da sessão via Supabase
    const { state, saveCreds } = await useSupabaseAuthState('bot_session');
    
    const sock = makeWASocket({ 
        logger: pino({ level: 'silent' }), 
        auth: state,
        browser: ['Ubuntu', 'Chrome', '122.0.6261.111']
    });

    sock.ev.on('creds.update', saveCreds);

    iniciarMonitorMacrodroid(sock);

    sock.ev.on('messages.upsert', async (chatUpdate) => {
        const mek = chatUpdate.messages[0];
        if (!mek.message || mek.key.fromMe) return;

        const sender = mek.key.remoteJid;
        const participante = mek.key.participant || sender; 
        const usuarioTag = `@${participante.split('@')[0]}`;
        const text = (mek.message.conversation || mek.message.extendedTextMessage?.text || mek.message.imageMessage?.caption || mek.message.documentMessage?.caption || "").trim();
        const isGroup = sender.endsWith('@g.us');

        const sendMention = async (mensagem) => {
            await sock.sendMessage(sender, { 
                text: `${mensagem}\n\n${usuarioTag}`, 
                mentions: [participante],
                contextInfo: { mentionedJid: [participante] }
            });
        };

        async function verificarAdmin(userJid) {
            if (!isGroup) return true;
            try {
                const metadata = await sock.groupMetadata(sender);
                const participant = metadata.participants.find(p => p.id === userJid);
                return participant && (participant.admin === 'admin' || participant.admin === 'superadmin');
            } catch (err) {
                return false;
            }
        }

        if (isGroup) {
            const isAdmin = await verificarAdmin(participante);

            if (!isAdmin) {
                const contextInfo = mek.message.extendedTextMessage?.contextInfo || {};
                const mentions = contextInfo.mentionedJid || [];
                
                const mencionaGrupo = mentions.includes(sender) || 
                                     contextInfo.isGroupJidMentioned === true ||
                                     text.includes('Este grupo foi mencionado') ||
                                     text.includes('@g.us');

                if (mencionaGrupo) {
                    try {
                        await sock.sendMessage(sender, { delete: mek.key });
                        await sock.groupParticipantsUpdate(sender, [participante], "remove");
                        await sock.sendMessage(sender, { 
                            text: `❌ ${usuarioTag} foi removido(a) automaticamente por causa de mencionar o grupo!`,
                            mentions: [participante]
                        });
                    } catch (err) {
                        console.log("Erro ao aplicar moderação de menção ao grupo:", err);
                    }
                    return;
                }

                const regexLink = /(https?:\/\/[^\s]+|www\.[^\s]+|[a-zA-Z0-9][-a-zA-Z0-90-9]+\.(com|net|org|edu|gov|mil|br|pt|mz|info|io|me|tk|ml|ga|cf|gq)\b)/i;

                if (regexLink.test(text)) {
                    try {
                        await sock.sendMessage(sender, { delete: mek.key });
                        await sock.groupParticipantsUpdate(sender, [participante], "remove");
                        await sock.sendMessage(sender, { 
                            text: `❌ ${usuarioTag} foi removido(a) automaticamente por causa de mandar link e é proibido!`,
                            mentions: [participante]
                        });
                    } catch (err) {
                        console.log("Erro ao aplicar moderação de link:", err);
                    }
                    return;
                }
            }
        }

        // --- LÓGICA CORRIGIDA DE SESSÃO DO .addcmd (Passos Interativos) ---
        if (sessoesAdmin[participante] && !text.startsWith('.')) {
            const sessao = sessoesAdmin[participante];

            if (sessao.step === 'escolher_acao') {
                if (text === '1') {
                    sessao.step = 'aguardando_comando';
                    await sock.sendMessage(sender, { text: '➕ Digite o nome do **novo comando** (ex: `regras` ou `pix`):' }, { quoted: mek });
                    return;
                } else if (text === '2') {
                    sessao.step = 'aguardando_exclusao';
                    await sock.sendMessage(sender, { text: '🗑️ Digite o nome do comando que deseja **excluir**:' }, { quoted: mek });
                    return;
                } else {
                    await sock.sendMessage(sender, { text: '⚠️ Opção inválida. Responda apenas com **1** (adicionar) ou **2** (excluir).' }, { quoted: mek });
                    return;
                }
            }

            if (sessao.step === 'aguardando_comando') {
                sessao.novoComando = text.toLowerCase().trim();
                sessao.step = 'aguardando_resposta';
                await sock.sendMessage(sender, { text: `💬 Agora digite a **resposta** que o bot deve enviar quando alguém usar o comando \`${sessao.novoComando}\`:` }, { quoted: mek });
                return;
            }

            if (sessao.step === 'aguardando_resposta') {
                const respostaComando = text.trim();
                
                // Salvar no Supabase
                const { error } = await supabase.from('comandos_customizados').upsert({
                    comando: sessao.novoComando,
                    resposta: respostaComando
                });

                if (!error) {
                    sessao.acoesRealizadas.push({
                        tipo: 'adicao',
                        comando: sessao.novoComando,
                        resposta: respostaComando
                    });
                    await sock.sendMessage(sender, { text: `✅ Comando \`${sessao.novoComando}\` adicionado com sucesso!\n\nEnvie mais comandos ou digite \`.addfm\` para ver o relatório e fechar a sessão.` }, { quoted: mek });
                } else {
                    await sock.sendMessage(sender, { text: `❌ Erro ao salvar o comando no banco de dados.` }, { quoted: mek });
                }

                // Reinicia o ciclo para permitir adicionar outro ou finalizar com .addfm
                sessao.step = 'escolher_acao';
                await sock.sendMessage(sender, { text: '🛠️ Deseja fazer mais alguma alteração?\n1️⃣ Adicionar outro comando\n2️⃣ Quero excluir\n\n*(Ou digite `.addfm` para encerrar e ver o relatório)*' }, { quoted: mek });
                return;
            }

            if (sessao.step === 'aguardando_exclusao') {
                const comandoExcluir = text.toLowerCase().trim();

                const { error } = await supabase.from('comandos_customizados').delete().eq('comando', comandoExcluir);

                if (!error) {
                    sessao.acoesRealizadas.push({
                        tipo: 'exclusao',
                        comando: comandoExcluir
                    });
                    await sock.sendMessage(sender, { text: `🗑️ Comando \`${comandoExcluir}\` excluído com sucesso!` }, { quoted: mek });
                } else {
                    await sock.sendMessage(sender, { text: `❌ Erro ao tentar excluir o comando.` }, { quoted: mek });
                }

                sessao.step = 'escolher_acao';
                await sock.sendMessage(sender, { text: '🛠️ Deseja fazer mais alguma alteração?\n1️⃣ Adicionar novo comando\n2️⃣ Quero excluir outro\n\n*(Ou digite `.addfm` para encerrar e ver o relatório)*' }, { quoted: mek });
                return;
            }
        }
        // -------------------------------------------------------------

        if (text.startsWith('.')) {
            if (!isGroup) {
                await sock.sendMessage(sender, { text: '❌ Este comando só pode ser usado dentro de grupos.' }, { quoted: mek });
                return;
            }

            const isAdminGeral = await verificarAdmin(participante);
            if (!isAdminGeral) {
                await sock.sendMessage(sender, { text: '❌ Não tens permissão para usar este comando.' }, { quoted: mek });
                return;
            }

            const comandoInput = text.trim();

            if (comandoInput.startsWith('.ban')) {
                let alvoBan = mek.message.extendedTextMessage?.contextInfo?.participant;
                
                if (!alvoBan) {
                    const mentions = mek.message.extendedTextMessage?.contextInfo?.mentionedJid || [];
                    if (mentions.length > 0) {
                        alvoBan = mentions[0];
                    }
                }

                if (!alvoBan) {
                    await sock.sendMessage(sender, { text: '⚠️ Responda à mensagem da pessoa ou mencione-a junto com `.ban` para removê-la.', quoted: mek });
                    return;
                }

                try {
                    await sock.groupParticipantsUpdate(sender, [alvoBan], "remove");
                    await sock.sendMessage(sender, { 
                        text: `🔨 O membro @${alvoBan.split('@')[0]} foi banido(a) do grupo por ordem de um administrador.`,
                        mentions: [alvoBan]
                    });
                } catch (err) {
                    await sock.sendMessage(sender, { text: `❌ Erro ao tentar banir o membro. Verifique se o bot possui privilégios de administrador.` }, { quoted: mek });
                }
                return;
            }

            if (comandoInput === '.grupo f') {
                try {
                    await sock.groupSettingUpdate(sender, 'announcement');
                    await sock.sendMessage(sender, { text: '🤖 GRUPO FECHADO🔒' }, { quoted: mek });
                } catch (err) {
                    await sock.sendMessage(sender, { text: '❌ Erro ao tentar fechar o grupo. Certifique-se de que o bot é administrador.' }, { quoted: mek });
                }
                return;
            }

            if (comandoInput === '.grupo a') {
                try {
                    await sock.groupSettingUpdate(sender, 'not_announcement');
                    
                    const metadata = await sock.groupMetadata(sender);
                    const allParticipants = metadata.participants.map(p => p.id);

                    await sock.sendMessage(sender, { 
                        text: '🤖 GRUPO ABERTO 🔓',
                        mentions: allParticipants
                    });
                } catch (err) {
                    await sock.sendMessage(sender, { text: '❌ Erro ao tentar abrir o grupo. Certifique-se de que o bot é administrador.' }, { quoted: mek });
                }
                return;
            }

            if (comandoInput === '.addcmd') {
                sessoesAdmin[participante] = {
                    step: 'escolher_acao',
                    acoesRealizadas: []
                };

                await sock.sendMessage(sender, { 
                    text: '🛠️ **Gestão de Comandos**\n\nO que deseja fazer?\n1️⃣ Quero adicionar novo comando\n2️⃣ Quero excluir\n\n*(Responda com 1 ou 2)*' 
                }, { quoted: mek });
                return;
            }

            if (comandoInput === '.addfm') {
                const sessao = sessoesAdmin[participante];
                if (!sessao) {
                    await sock.sendMessage(sender, { text: '⚠️ Não tem nenhum processo ativo. Digite `.addcmd` primeiro.' }, { quoted: mek });
                    return;
                }

                let relatorio = `📊 **RELATÓRIO DA SESSÃO (.addfm)**\n\n`;
                relatorio += `👤 **Admin:** ${usuarioTag}\n`;
                relatorio += `🕒 **Total de alterações:** ${sessao.acoesRealizadas.length}\n\n`;

                if (sessao.acoesRealizadas.length === 0) {
                    relatorio += `Nenhuma alteração efetuada.\n`;
                } else {
                    sessao.acoesRealizadas.forEach((ac, index) => {
                        if (ac.tipo === 'adicao') {
                            relatorio += `${index + 1}. ➕ **Adicionado:** \`${ac.comando}\`\n   Resp: ${ac.resposta}\n`;
                        } else if (ac.tipo === 'exclusao') {
                            relatorio += `${index + 1}. 🗑️ **Excluído:** \`${ac.comando}\`\n`;
                        }
                    });
                }

                await sock.sendMessage(sender, { text: relatorio, mentions: [participante] }, { quoted: mek });
                delete sessoesAdmin[participante];
                return;
            }

            if (text.toLowerCase().startsWith('.comprar')) {
                const partes = text.trim().split(/\s+/);
                
                if (partes.length < 3) {
                    await sendMention(`❌ *Formato inválido!*\nUse: \`.comprar [pacote] [numero]\` ou \`.comprar [pacote] [numero] [referencia]\``);
                    return;
                }

                const pacoteSolicitado = partes[1].toLowerCase();
                const telefoneSolicitado = partes[2];
                
                if (!/^\d{9}$/.test(telefoneSolicitado) || !/^8[45]/.test(telefoneSolicitado)) {
                    await sendMention(`❌ *Número de telefone inválido!* Deve ter 9 dígitos e começar por 84 ou 85.`);
                    return;
                }

                let referenciaInformada = null;
                const refIndex = partes.findIndex(p => p.toLowerCase() === 'ref:' || p.toLowerCase() === 'ref');
                if (refIndex !== -1 && partes[refIndex + 1]) {
                    referenciaInformada = partes[refIndex + 1];
                } else if (partes.length >= 4 && !partes[3].toLowerCase().startsWith('ref')) {
                    referenciaInformada = partes[3];
                }

                let referenciaFinal = referenciaInformada;
                let transacaoReal = null;

                if (referenciaFinal) {
                    referenciaFinal = referenciaFinal.replace(/\.$/, "").trim();

                    const { data: txEncontrada } = await supabase
                        .from('transecoes_pendentes')
                        .select('*')
                        .eq('referencia', referenciaFinal)
                        .eq('status', 'pendente')
                        .maybeSingle();

                    transacaoReal = txEncontrada;

                    if (!transacaoReal) {
                        await sendMention(`❌ *Referência inválida ou já processada!* Verifique o código enviado.`);
                        return;
                    }
                } else {
                    referenciaFinal = 'ADM' + Date.now();
                }

                const { data: dadosPreco } = await supabase
                    .from('tabela_precos')
                    .select('*')
                    .ilike('megas', `%${pacoteSolicitado}%`)
                    .maybeSingle();

                const valorTransacao = dadosPreco?.valor || 0;
                const megasFinais = dadosPreco?.megas || partes[1].toUpperCase();

                if (transacaoReal) {
                    await supabase.from('transecoes_pendentes').update({ status: 'processado' }).eq('id', transacaoReal.id);
                } else {
                    await supabase.from('transecoes_pendentes').insert([{
                        referencia: referenciaFinal,
                        valor: valorTransacao,
                        status: 'processado'
                    }]).select();
                }

                await supabase.from('memoria_aguardando').insert([{
                    sender: participante,
                    valor: valorTransacao,
                    referencia: referenciaFinal,
                    status: 'usado',
                    usado_por: usuarioTag,
                    data_uso: new Date().toISOString()
                }]);

                await supabase.from('fila_macrodroid').insert([{
                    telefone: telefoneSolicitado,
                    pacote: megasFinais,
                    status: 'pendente',
                    sender: participante,
                    referencia: referenciaFinal
                }]);

                const dataHoraAtual = new Date().toLocaleString('pt-PT', { timeZone: 'Africa/Maputo' });
                const msgSucessoComprar = `✅ *PEDIDO CRIADO COM SUCESSO!*\n\n💰 Referência: ${referenciaFinal}\n📊 Megas: ${megasFinais}\n📱 Número: ${telefoneSolicitado}\n📍 Grupo: Vendas de Megas\n\n🔄 Pedido registrado e aguardando processamento.\n⏰ ${dataHoraAtual}`;

                await sendMention(msgSucessoComprar);
                return;
            }

            return;
        }

if (text.includes("Confirmado") || text.includes("ID da transacao")) {
            let referencia = text.match(/(Confirmado|ID da transacao)[:\s]+([A-Z0-9.]+)/i)?.[2] || "N/A";
            referencia = referencia.replace(/\.$/, "").trim();

            let textoSemPara = text.replace(/para\s+(8[457]\d{7})/gi, 'REMOVIDO');
            let numerosEncontrados = textoSemPara.match(/\b(8[45]\s*\d{3}\s*\d{4}|8[45]\d{7})\b/g) || [];
            let numeroVodacom = null;

            if (numerosEncontrados.length > 0) {
                let ultimoNum = numerosEncontrados[numerosEncontrados.length - 1].replace(/\D/g, '');
                if (ultimoNum.startsWith('84') || ultimoNum.startsWith('85')) {
                    numeroVodacom = ultimoNum;
                }
            }

            const { data: jaUsado } = await supabase
                .from('memoria_aguardando')
                .select('*')
                .eq('referencia', referencia)
                .maybeSingle();
            
            if (jaUsado) {
                const dataFormatada = new Date(jaUsado.data_uso || Date.now()).toLocaleString('pt-PT');
                await sendMention(`❌ ${usuarioTag} *Comprovativo já utilizado!*\n\n👤 *Utilizado por:* ${jaUsado.usado_por || 'Desconhecido'}\n📅 *Data:* ${dataFormatada}\n\nEste comprovativo não pode ser processado novamente.`);
                return;
            }

            const { data: transacaoReal } = await supabase
                .from('transecoes_pendentes')
                .select('*')
                .eq('referencia', referencia)
                .eq('status', 'pendente')
                .maybeSingle();

            if (!transacaoReal) {
                await sendMention(`❌ *COMPROVATIVO INVÁLIDO OU NÃO ENCONTRADO!*\n\nVerifique se a referência está correta ou se já foi processada.`);
                return;
            }

            if (numeroVodacom) {
                await supabase.from('memoria_aguardando').insert([{ 
                    sender: participante, 
                    valor: transacaoReal.valor, 
                    referencia: referencia, 
                    status: 'usado',
                    usado_por: usuarioTag,
                    data_uso: new Date().toISOString()
                }]);
                
                await supabase.from('transecoes_pendentes').update({ status: 'processado' }).eq('id', transacaoReal.id);

                const { data: preco } = await supabase.from('tabela_precos').select('megas').eq('valor', transacaoReal.valor).maybeSingle();
                
                await supabase.from('fila_macrodroid').insert([{
                    telefone: numeroVodacom,
                    pacote: preco?.megas || 'N/A',
                    status: 'pendente',
                    sender: participante,
                    referencia: referencia
                }]);

                const msg = `✅ *Pedido Recebido!*\n\n💰 *Referência:* ${referencia}\n📊 *Megas:* ${preco?.megas || 'N/A'}\n📱 *Número:* ${numeroVodacom}\n\n_⏳Processando... Aguarde enquanto o Sistema executa a transferência_`;
                await sendMention(msg);
                return;
            }

            await supabase.from('memoria_aguardando').insert([{ 
                sender: participante, 
                valor: transacaoReal.valor, 
                referencia: referencia, 
                status: 'pendente' 
            }]);
            
            await supabase.from('transecoes_pendentes').update({ status: 'em_uso' }).eq('id', transacaoReal.id);
            
            await sendMention(`✅ *Comprovativo aprovado!*\nEnvie o número Vodacom agora para concluir.`);
            return;
        }

        let numeroLimpoText = text.replace(/\D/g, '');
        if (numeroLimpoText.length === 9 && /^8[45]/.test(numeroLimpoText)) {
            const { data: mem } = await supabase.from('memoria_aguardando').select('*').eq('sender', participante).eq('status', 'pendente').order('id', { ascending: false }).limit(1).maybeSingle();
            
            if (mem) {
                await supabase.from('memoria_aguardando').update({ status: 'usado', usado_por: usuarioTag, data_uso: new Date().toISOString() }).eq('id', mem.id);
                await supabase.from('transecoes_pendentes').update({ status: 'processado' }).eq('referencia', mem.referencia);

                const { data: preco } = await supabase.from('tabela_precos').select('megas').eq('valor', mem.valor).maybeSingle();
                
                await supabase.from('fila_macrodroid').insert([{
                    telefone: numeroLimpoText,
                    pacote: preco?.megas || 'N/A',
                    status: 'pendente',
                    sender: participante,
                    referencia: mem.referencia
                }]);

                const msg = `✅ *Pedido Recebido!*\n\n💰 *Referência:* ${mem.referencia}\n📊 *Megas:* ${preco?.megas || 'N/A'}\n📱 *Número:* ${numeroLimpoText}\n\n_⏳Processando... Aguarde enquanto o Sistema executa a transferência_`;
                await sendMention(msg);
            }
            return;
        }

        const cmd = text.toLowerCase();
        const { data } = await supabase.from('comandos_customizados').select('resposta').eq('comando', cmd).maybeSingle();
        if (data) {
            await sendMention(data.resposta);
        }

        const isImage = mek.message.imageMessage || 
                        (mek.message.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage) ||
                        mek.message.documentMessage?.mimetype?.startsWith('image/');
                        
        const isAudio = mek.message.audioMessage || mek.message.voiceMessage;

        if (isImage || isAudio) {
            if (isGroup) {
                const isAdminMidia = await verificarAdmin(participante);
                if (!isAdminMidia) {
                    try {
                        await sock.sendMessage(sender, { delete: mek.key });
                        
                        let mensagemAviso = isImage 
                            ? `❌ Processamento de imagens desactivado \n📄 Solicitamos que o comprovante seja enviado em formato de texto.\n\nℹ️ Esta medida foi adotada para garantir que o sistema funcione de forma mais rápida, estável e com menos falhas.`
                            : `❌ Processamento de áudios desactivado \n📄 Solicitamos que o comprovante seja enviado em formato de texto.\n\nℹ️ Esta medida foi adotada para garantir que o sistema funcione de forma mais rápida, estável e com menos falhas.`;

                        await sock.sendMessage(sender, { 
                            text: `${mensagemAviso}\n\n${usuarioTag}`,
                            mentions: [participante],
                            contextInfo: { mentionedJid: [participante] }
                        });
                    } catch (err) {
                        console.log("Erro ao apagar multimédia (imagem/áudio):", err);
                    }
                    return;
                }
            }
        }
    });
}

function iniciarMonitorMacrodroid(sock) {
    setInterval(async () => {
        try {
            // Verifique se a constante abaixo é "supabase" ou o nome que usa no seu código
            const { data: concluidosMacro, error: errMacro } = await supabase
                .from('historico_concluidos')
                .select('*');

            if (errMacro || !concluidosMacro || concluidosMacro.length === 0) return;

            for (let itemMacro of concluidosMacro) {
                let numLimpoMacro = itemMacro.telefone.replace(/\D/g, '');
                if (numLimpoMacro.length > 9) {
                    numLimpoMacro = numLimpoMacro.slice(-9);
                }

                const { data: pedidosFila, error: errFila } = await supabase
                    .from('fila_macrodroid')
                    .select('*')
                    .eq('status', 'pendente')
                    .order('id', { ascending: true });

                if (errFila || !pedidosFila) continue;

                const pedidoFila = pedidosFila.find(p => {
                    let numFila = p.telefone.replace(/\D/g, '');
                    let matchNumero = numFila.includes(numLimpoMacro) || numLimpoMacro.includes(numFila);
                    let matchPacote = itemMacro.pacote.toLowerCase().includes(p.pacote.toLowerCase()) || p.pacote.toLowerCase().includes(itemMacro.pacote.toLowerCase());
                    return matchNumero && matchPacote;
                });

                if (pedidoFila) {
                    await supabase
                        .from('fila_macrodroid')
                        .update({ status: 'concluido' })
                        .eq('id', pedidoFila.id);

                    let referenciaTransacao = pedidoFila.referencia;
                    let clienteSender = pedidoFila.sender;

                    if (!referenciaTransacao || !clienteSender) {
                        const { data: dadosMemoria } = await supabase
                            .from('memoria_aguardando')
                            .select('referencia, sender')
                            .eq('status', 'usado')
                            .order('id', { ascending: false })
                            .limit(1)
                            .maybeSingle();

                        if (dadosMemoria) {
                            referenciaTransacao = referenciaTransacao || dadosMemoria.referencia;
                            clienteSender = clienteSender || dadosMemoria.sender;
                        }
                    }

                    referenciaTransacao = referenciaTransacao || 'N/A';
                    const clienteTag = clienteSender ? `@${clienteSender.split('@')[0]}` : '@Cliente';

                    const grupoJid = "120363411305953520@g.us"; 
                    const dataHoraAtual = new Date().toLocaleString('pt-PT', { timeZone: 'Africa/Maputo' });

                    const mensagemSucesso = `✅ *Transação Concluída Com Sucesso*\n\n💰 *Referência:* ${referenciaTransacao}\n📱 *Telefone:* ${pedidoFila.telefone}\n📊 *Pacote:* ${pedidoFila.pacote}\n⏰ *Data/Hora:* ${dataHoraAtual}\n👤 *Cliente:* ${clienteTag}\n\n_Transferencia Processada Automáticamente Pelo Sistema_`;

                    try {
                        await sock.sendMessage(grupoJid, { 
                            text: mensagemSucesso,
                            mentions: clienteSender ? [clienteSender] : []
                        });
                    } catch (sendErr) {
                        console.log("Erro ao enviar mensagem para o grupo de avisos:", sendErr);
                    }

                    console.log(`Transação para o número ${pedidoFila.telefone} validada com sucesso!`);
                }

                await supabase
                    .from('historico_concluidos')
                    .delete()
                    .eq('id', itemMacro.id);
            }
        } catch (err) {
            console.log("Erro no monitor do MacroDroid:", err);
        }
    }, 5000);
}

startBot();
