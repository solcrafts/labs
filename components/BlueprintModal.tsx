import React, { useState, useMemo, useEffect } from 'react';
import { Idea, Blueprint, AISettings, PumpLogoOption, PumpTokenInfo } from '../types';
import { generateDappBuildPrompt, generatePumpLogos, generatePumpTokenInfo } from '../services/ai';
import { X, Terminal, Cpu, FileText, CheckCircle2, Copy, Download, Coins } from 'lucide-react';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { PumpSdk, getBuyTokenAmountFromSolAmount, GLOBAL_PDA, PUMP_FEE_CONFIG_PDA, getPumpProgram, getPumpAmmProgram } from '@pump-fun/pump-sdk';
import { Keypair, Transaction } from '@solana/web3.js';
import BN from 'bn.js';
import { PDFDocument, StandardFonts, rgb, PDFFont } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';

interface BlueprintModalProps {
    idea: Idea;
    blueprint: Blueprint | undefined;
    onClose: () => void;
    t: any;
    aiConfig?: AISettings;
    onUpdateIdea?: (ideaId: string, updater: (idea: Idea) => Idea) => void;
}

const CUSTOM_FONT_PATHS = ['/fonts/NotoSansSC-Regular.otf'];
let cachedFontBytes: Promise<Uint8Array | null> | null = null;

const loadCustomFontBytes = async () => {
    if (!cachedFontBytes) {
        cachedFontBytes = (async () => {
            for (const path of CUSTOM_FONT_PATHS) {
                try {
                    const response = await fetch(path);
                    if (!response.ok) {
                        continue;
                    }
                    const buffer = await response.arrayBuffer();
                    if (buffer.byteLength === 0) continue;
                    return new Uint8Array(buffer);
                } catch (error) {
                    console.warn(`Failed to load font at ${path}`, error);
                    continue;
                }
            }
            console.warn('Failed to load custom PDF font from any known path.');
            return null;
        })();
    }
    return cachedFontBytes;
};

const wrapTextLines = (text: string, font: PDFFont, size: number, maxWidth: number) => {
    const results: string[] = [];
    const breakWord = (word: string) => {
        let current = '';
        for (const char of word) {
            const candidate = `${current}${char}`;
            if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
                current = candidate;
            } else {
                if (current) {
                    results.push(current);
                }
                current = char;
            }
        }
        if (current) {
            results.push(current);
        }
    };

    if (!text.trim()) {
        return [''];
    }

    const words = text.split(' ');
    let currentLine = '';
    const flushCurrent = () => {
        if (currentLine) {
            results.push(currentLine);
            currentLine = '';
        }
    };

    for (const word of words) {
        const candidate = currentLine ? `${currentLine} ${word}` : word;
        if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
            currentLine = candidate;
            continue;
        }

        flushCurrent();

        if (font.widthOfTextAtSize(word, size) <= maxWidth) {
            currentLine = word;
            continue;
        }

        breakWord(word);
    }

    flushCurrent();
    return results;
};

const createPdfBlob = async (text: string) => {
    const pdfDoc = await PDFDocument.create();
    pdfDoc.registerFontkit(fontkit);
    const customFontBytes = await loadCustomFontBytes();
    const font = customFontBytes
        ? await pdfDoc.embedFont(customFontBytes)
        : await pdfDoc.embedFont(StandardFonts.Helvetica);
    const fontSize = 12;
    const lineHeight = 16;
    const margin = 36;
    let page = pdfDoc.addPage([612, 792]);
    let y = page.getHeight() - margin;
    const maxWidth = page.getWidth() - margin * 2;

    for (const rawLine of text.split('\n')) {
        const lines = wrapTextLines(rawLine, font, fontSize, maxWidth);
        for (const line of lines) {
            if (y <= margin) {
                page = pdfDoc.addPage([612, 792]);
                y = page.getHeight() - margin;
            }
            page.drawText(line, {
                x: margin,
                y,
                font,
                size: fontSize,
                color: rgb(0.93, 0.93, 0.93),
            });
            y -= lineHeight;
        }
        y -= lineHeight / 2;
    }

    const pdfBytes = await pdfDoc.save();
    return new Blob([pdfBytes], { type: 'application/pdf' });
};

const blueprintToMarkdown = (idea: Idea, blueprint: Blueprint) => {
    const sections = [
        `# ${idea.title}`,
        ``,
        `**Ecosystem:** ${idea.ecosystem}`,
        `**Sector:** ${idea.sector}`,
        `**Degen Score:** ${idea.degenScore}%`,
        ``,
        `## Executive Summary`,
        blueprint.overview,
        ``,
        `## Tokenomics`,
        blueprint.tokenomics,
        ``,
        `## Roadmap`,
        blueprint.roadmap,
        ``,
        `## Technical Architecture`,
        blueprint.technicalArchitecture,
    ];

    if (blueprint.contractCode) {
        sections.push(``, `## Contract Code`, '```solidity', blueprint.contractCode, '```');
    }

    if (blueprint.frontendSnippet) {
        sections.push(``, `## Frontend Snippet`, '```tsx', blueprint.frontendSnippet, '```');
    }

    return sections.join('\n');
};

const BlueprintModal: React.FC<BlueprintModalProps> = ({ idea, blueprint, onClose, t, aiConfig, onUpdateIdea }) => {
    const [activeTab, setActiveTab] = useState<'DOCS' | 'BUILDER'>('DOCS');
    const [buildLogs, setBuildLogs] = useState<string[]>([]);
    const [buildStage, setBuildStage] = useState<'IDLE' | 'DAPP' | 'MINT_TOKEN'>(idea.builderStage ?? 'IDLE');
    const [dappPrompt, setDappPrompt] = useState<string>(idea.dappPrompt ?? '');
    const [isGeneratingPrompt, setIsGeneratingPrompt] = useState(false);
    const [pumpLogos, setPumpLogos] = useState<PumpLogoOption[]>(idea.pumpLogos ?? []);
    const [selectedLogoId, setSelectedLogoId] = useState<string | undefined>(idea.selectedPumpLogoId);
    const [buyAmountSol, setBuyAmountSol] = useState<string>(idea.pumpBuyAmountSol ?? '0.001');
    const [pumpToken, setPumpToken] = useState<PumpTokenInfo>(() => idea.pumpToken ?? {
        name: '',
        symbol: '',
        description: '',
        website: '',
        twitter: '',
        telegram: '',
        totalSupply: '',
        metadataUri: ''
    });
    const [isGeneratingMint, setIsGeneratingMint] = useState(false);
    const [mintStatus, setMintStatus] = useState<Idea['mintStatus']>(idea.mintStatus ?? 'IDLE');
    const [mintTx, setMintTx] = useState<string | undefined>(idea.mintTx);
    const [mintAddress, setMintAddress] = useState<string | undefined>(idea.mintAddress);
    const [mintError, setMintError] = useState<string | undefined>(idea.mintError);
    const [showMintSuccess, setShowMintSuccess] = useState(false);
    const blueprintMarkdown = useMemo(() => blueprint ? blueprintToMarkdown(idea, blueprint) : '', [blueprint, idea]);
    const { connection } = useConnection();
    const { publicKey, sendTransaction, connected } = useWallet();
    const pumpUrl = mintAddress ? `https://pump.fun/${mintAddress}` : '';

    const addToLog = (msg: string) => setBuildLogs(prev => [...prev, `[${new Date().toLocaleTimeString()}] ${msg}`]);

    useEffect(() => {
        setBuildLogs([]);
        setDappPrompt(idea.dappPrompt ?? '');
        setPumpLogos(idea.pumpLogos ?? []);
        setSelectedLogoId(idea.selectedPumpLogoId);
        setBuyAmountSol(idea.pumpBuyAmountSol ?? '0.001');
        setPumpToken(idea.pumpToken ?? {
            name: '',
            symbol: '',
            description: '',
            website: '',
            twitter: '',
            telegram: '',
            totalSupply: '',
            metadataUri: ''
        });
        const inferredStage = idea.builderStage
            ?? (idea.pumpToken || (idea.pumpLogos && idea.pumpLogos.length > 0)
                ? 'MINT_TOKEN'
                : idea.dappPrompt
                    ? 'DAPP'
                    : 'IDLE');
        setBuildStage(inferredStage);
        setMintStatus(idea.mintStatus ?? 'IDLE');
        setMintTx(idea.mintTx);
        setMintAddress(idea.mintAddress);
        setMintError(idea.mintError);
        setShowMintSuccess(idea.mintStatus === 'SUCCESS');
    }, [idea.id]);

    const pushIdeaUpdate = (updater: (idea: Idea) => Idea) => {
        onUpdateIdea?.(idea.id, updater);
    };

    const setStage = (stage: 'IDLE' | 'DAPP' | 'MINT_TOKEN') => {
        setBuildStage(stage);
        pushIdeaUpdate(prev => ({ ...prev, builderStage: stage }));
    };

    const handleStartDapp = async () => {
        setStage('DAPP');
        addToLog("Initializing DAPP prompt generation...");
        if (dappPrompt) {
            addToLog("DAPP prompt loaded from cache.");
            return;
        }
        try {
            setIsGeneratingPrompt(true);
            const prompt = await generateDappBuildPrompt(idea, aiConfig);
            setDappPrompt(prompt);
            addToLog("DAPP prompt ready. Paste into your vibe coding IDE.");
            pushIdeaUpdate(prev => ({ ...prev, dappPrompt: prompt, builderStage: 'DAPP' }));
        } catch (e) {
            addToLog("Error generating DAPP prompt.");
        } finally {
            setIsGeneratingPrompt(false);
        }
    };

    const fallbackLogos: PumpLogoOption[] = [
        {
            id: 'fallback-1',
            label: 'Pulse',
            svg: '<svg width="128" height="128" viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg"><rect width="128" height="128" rx="24" fill="#0B1220"/><path d="M18 72h24l10-28 14 48 12-36h32" stroke="#22D3EE" stroke-width="8" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>'
        },
        {
            id: 'fallback-2',
            label: 'Orbit',
            svg: '<svg width="128" height="128" viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg"><rect width="128" height="128" rx="24" fill="#0B1220"/><circle cx="64" cy="64" r="26" stroke="#F97316" stroke-width="8" fill="none"/><ellipse cx="64" cy="64" rx="44" ry="18" stroke="#22D3EE" stroke-width="6" fill="none"/></svg>'
        },
        {
            id: 'fallback-3',
            label: 'Shard',
            svg: '<svg width="128" height="128" viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg"><rect width="128" height="128" rx="24" fill="#0B1220"/><path d="M64 16L92 56 64 112 36 56Z" fill="#22D3EE"/><path d="M64 16L92 56H36Z" fill="#F97316" opacity="0.85"/></svg>'
        },
        {
            id: 'fallback-4',
            label: 'Signal',
            svg: '<svg width="128" height="128" viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg"><rect width="128" height="128" rx="24" fill="#0B1220"/><path d="M32 88c20-36 44-36 64 0" stroke="#22D3EE" stroke-width="8" fill="none"/><circle cx="64" cy="52" r="12" fill="#F97316"/></svg>'
        }
    ];

    const normalizePumpToken = (raw: any): PumpTokenInfo => ({
        name: raw?.name ?? idea.title,
        symbol: raw?.symbol ?? idea.title.slice(0, 5).toUpperCase(),
        description: raw?.description ?? idea.description,
        website: raw?.website ?? '',
        twitter: raw?.twitter ?? '',
        telegram: raw?.telegram ?? '',
        totalSupply: raw?.totalSupply ?? '1000000000',
        metadataUri: raw?.metadataUri ?? ''
    });

    const normalizeSvg = (svg: string) => {
        if (!svg) return svg;
        let out = svg.replace(/width=\"[^\"]*\"/i, 'width="100%"');
        out = out.replace(/height=\"[^\"]*\"/i, 'height="100%"');
        return out;
    };

    const toBase64 = (value: string) => {
        try {
            return btoa(unescape(encodeURIComponent(value)));
        } catch {
            return btoa(value);
        }
    };

    const buildMetadataUri = () => {
        if (pumpToken.metadataUri) return pumpToken.metadataUri;
        const selectedLogo = pumpLogos.find(logo => logo.id === selectedLogoId);
        const svg = selectedLogo?.svg || '';
        const imageDataUrl = svg ? `data:image/svg+xml;base64,${toBase64(svg)}` : '';
        const payload = {
            name: pumpToken.name || idea.title,
            symbol: pumpToken.symbol || idea.title.slice(0, 5).toUpperCase(),
            description: pumpToken.description || idea.description,
            image: imageDataUrl,
            external_url: pumpToken.website || '',
            properties: {
                files: imageDataUrl ? [{ uri: imageDataUrl, type: 'image/svg+xml' }] : [],
                category: 'image'
            }
        };
        return `data:application/json;base64,${toBase64(JSON.stringify(payload))}`;
    };

    const clampText = (value: string, max: number) => {
        if (!value) return value;
        return value.length > max ? value.slice(0, max) : value;
    };

    const sanitizeMintInputs = () => {
        const rawName = pumpToken.name || idea.title;
        const rawSymbol = (pumpToken.symbol || idea.title.slice(0, 5)).toUpperCase();
        const name = clampText(rawName, 32);
        const symbol = clampText(rawSymbol, 10);
        const uri = buildMetadataUri();
        const safeUri = clampText(uri, 200);
        if (rawName !== name) addToLog("Name truncated to fit on-chain limits.");
        if (rawSymbol !== symbol) addToLog("Symbol truncated to fit on-chain limits.");
        if (uri !== safeUri) addToLog("Metadata URI too long. Truncated for mint.");
        return { name, symbol, uri: safeUri };
    };

    const handleMintToken = async () => {
        if (!connected || !publicKey || !sendTransaction) {
            addToLog("Wallet not connected. Please connect to mint.");
            return;
        }
        if (!selectedLogoId) {
            addToLog("Select a logo before minting.");
            return;
        }
        const solValue = Number(buyAmountSol);
        if (!Number.isFinite(solValue) || solValue <= 0) {
            addToLog("Invalid buy amount. Use a positive SOL value.");
            return;
        }
        setIsGeneratingMint(true);
        setMintStatus('PENDING');
        setMintError(undefined);
        pushIdeaUpdate(prev => ({ ...prev, mintStatus: 'PENDING', mintError: undefined, builderStage: 'MINT_TOKEN' }));

        try {
            addToLog("Preparing pump mint transaction...");
            if (!connection) {
                throw new Error("Solana connection not ready.");
            }
            const sdk = new PumpSdk(connection);
            if (!(sdk as any).pumpProgram) {
                (sdk as any).pumpProgram = getPumpProgram(connection);
            }
            if (!(sdk as any).pumpAmmProgram) {
                (sdk as any).pumpAmmProgram = getPumpAmmProgram(connection);
            }
            const mintKeypair = Keypair.generate();
            const { name, symbol, uri } = sanitizeMintInputs();
            const global = typeof (sdk as any).fetchGlobal === 'function'
                ? await (sdk as any).fetchGlobal()
                : await (sdk as any).pumpProgram.account.global.fetch(GLOBAL_PDA);
            const feeConfig = typeof (sdk as any).fetchFeeConfig === 'function'
                ? await (sdk as any).fetchFeeConfig()
                : await (sdk as any).pumpProgram.account.feeConfig.fetch(PUMP_FEE_CONFIG_PDA);
            const solAmount = new BN(Math.floor(solValue * 1_000_000_000));
            const amount = getBuyTokenAmountFromSolAmount({
                global,
                feeConfig,
                mintSupply: null,
                bondingCurve: null,
                amount: solAmount
            });
            const instructions = await sdk.createAndBuyInstructions({
                global,
                mint: mintKeypair.publicKey,
                name,
                symbol,
                uri,
                creator: publicKey,
                user: publicKey,
                solAmount,
                amount,
            });

            const tx = new Transaction().add(...instructions);
            tx.feePayer = publicKey;
            const latest = await connection.getLatestBlockhash();
            tx.recentBlockhash = latest.blockhash;

            const signature = await sendTransaction(tx, connection, { signers: [mintKeypair] });
            addToLog(`Transaction sent: ${signature.slice(0, 8)}...`);
            await connection.confirmTransaction({ signature, ...latest }, 'confirmed');

            const mintAddress = mintKeypair.publicKey.toBase58();
            setMintStatus('SUCCESS');
            setMintTx(signature);
            setMintAddress(mintAddress);
            setShowMintSuccess(true);

            const nextToken = { ...pumpToken, metadataUri: uri };
            setPumpToken(nextToken);
            pushIdeaUpdate(prev => ({
                ...prev,
                pumpToken: nextToken,
                pumpBuyAmountSol: buyAmountSol,
                mintStatus: 'SUCCESS',
                mintTx: signature,
                mintAddress,
                mintedAt: Date.now(),
                mintError: undefined,
                builderStage: 'MINT_TOKEN'
            }));
            addToLog("Pump token minted successfully.");
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            setMintStatus('ERROR');
            setMintError(message);
            pushIdeaUpdate(prev => ({ ...prev, mintStatus: 'ERROR', mintError: message, builderStage: 'MINT_TOKEN' }));
            addToLog(`Mint failed: ${message}`);
        } finally {
            setIsGeneratingMint(false);
        }
    };

    const handleEnterMintToken = async () => {
        setStage('MINT_TOKEN');
        if (pumpLogos.length > 0 && pumpToken.name) {
            addToLog("Pump token assets loaded from cache.");
            return;
        }
        try {
            setIsGeneratingMint(true);
            addToLog("Generating pump token assets...");
            const [logosRaw, tokenRaw] = await Promise.all([
                generatePumpLogos(idea, aiConfig),
                generatePumpTokenInfo(idea, aiConfig)
            ]);
            const logos = (logosRaw.length ? logosRaw : fallbackLogos).slice(0, 4).map((logo, idx) => ({
                id: logo.id ?? `logo-${idx}-${crypto.randomUUID()}`,
                label: logo.label ?? `Logo ${idx + 1}`,
                svg: normalizeSvg(logo.svg)
            }));
            const token = normalizePumpToken(tokenRaw);
            setPumpLogos(logos);
            setPumpToken(token);
            const nextSelected = selectedLogoId ?? logos[0]?.id;
            setSelectedLogoId(nextSelected);
            pushIdeaUpdate(prev => ({
                ...prev,
                pumpLogos: logos,
                pumpToken: token,
                selectedPumpLogoId: nextSelected,
                pumpBuyAmountSol: buyAmountSol
            }));
            addToLog("Pump token assets ready.");
        } catch (e) {
            addToLog("Error generating pump token assets.");
        } finally {
            setIsGeneratingMint(false);
        }
    };

    const downloadFile = (filename: string, data: Blob | string, mime: string) => {
        const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = filename;
        link.click();
        URL.revokeObjectURL(link.href);
    };

    const handleExportMarkdown = () => {
        if (!blueprint) return;
        const safeName = idea.title.replace(/[^a-z0-9]+/gi, '_') || 'blueprint';
        downloadFile(`${safeName}.md`, blueprintMarkdown, 'text/markdown');
    };

    const handleExportPdf = async () => {
        if (!blueprint) return;
        const safeName = idea.title.replace(/[^a-z0-9]+/gi, '_') || 'blueprint';
        const blob = await createPdfBlob(blueprintMarkdown || '');
        downloadFile(`${safeName}.pdf`, blob, 'application/pdf');
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/90 backdrop-blur-sm">
            <div className="bg-[#070B14] border border-white/10 w-full max-w-4xl h-[85vh] rounded-2xl flex flex-col shadow-[0_0_50px_rgba(0,0,0,0.8)] overflow-hidden">

                {/* Header */}
                <div className="flex items-center justify-between p-6 border-b border-white/10 bg-[#0B1220]">
                    <div>
                        <h2 className="text-xl font-bold text-white flex items-center gap-3">
                            {idea.title}
                            <span className="text-xs font-mono px-2 py-0.5 rounded bg-[#22D3EE]/10 text-[#22D3EE]">{t.blueprint_mode}</span>
                        </h2>
                        <p className="text-xs text-gray-500 font-mono mt-1">{idea.id}</p>
                    </div>
                    <button onClick={onClose} className="text-gray-400 hover:text-white transition-colors">
                        <X className="w-6 h-6" />
                    </button>
                </div>

                {/* Tabs */}
                <div className="flex border-b border-white/10">
                    <button
                        onClick={() => setActiveTab('DOCS')}
                        className={`px-6 py-3 text-sm font-mono transition-colors ${activeTab === 'DOCS' ? 'text-[#22D3EE] border-b-2 border-[#22D3EE] bg-[#22D3EE]/5' : 'text-gray-500 hover:text-white'}`}
                    >
                        {t.tab_docs}
                    </button>
                    <button
                        onClick={() => setActiveTab('BUILDER')}
                        className={`px-6 py-3 text-sm font-mono transition-colors ${activeTab === 'BUILDER' ? 'text-[#F97316] border-b-2 border-[#F97316] bg-[#F97316]/5' : 'text-gray-500 hover:text-white'}`}
                    >
                        {t.tab_builder}
                    </button>
                </div>

                {/* Content */}
                <div className="flex-1 overflow-y-auto p-8 custom-scrollbar">
                    {activeTab === 'DOCS' ? (
                        blueprint ? (
                            <div className="space-y-8 max-w-3xl mx-auto">
                                <section className="flex flex-col gap-4">
                                    <div className="flex flex-wrap gap-2 justify-end">
                                        <button
                                            onClick={handleExportMarkdown}
                                            disabled={!blueprint}
                                            className="flex items-center gap-2 px-3 py-1.5 bg-white/5 text-xs font-mono rounded-full border border-white/10 hover:border-white/30 disabled:opacity-50 disabled:cursor-not-allowed transition"
                                        >
                                            <FileText className="w-4 h-4 text-[#22D3EE]" /> Markdown
                                        </button>
                                        <button
                                            onClick={handleExportPdf}
                                            disabled={!blueprint}
                                            className="flex items-center gap-2 px-3 py-1.5 bg-white/5 text-xs font-mono rounded-full border border-white/10 hover:border-white/30 disabled:opacity-50 disabled:cursor-not-allowed transition"
                                        >
                                            <Download className="w-4 h-4 text-[#F97316]" /> PDF
                                        </button>
                                    </div>
                                    <h3 className="text-[#22D3EE] font-mono text-sm mb-3 uppercase tracking-widest flex items-center gap-2">
                                        <FileText className="w-4 h-4" /> {t.exec_summary}
                                    </h3>
                                    <div className="text-gray-300 leading-relaxed whitespace-pre-line text-sm">{blueprint.overview}</div>
                                </section>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                                    <section className="bg-white/5 p-6 rounded-lg border border-white/5">
                                        <h3 className="text-[#22D3EE] font-mono text-sm mb-3 uppercase tracking-widest">{t.tokenomics}</h3>
                                        <div className="text-gray-400 text-xs whitespace-pre-line leading-relaxed font-mono">{blueprint.tokenomics}</div>
                                    </section>
                                    <section className="bg-white/5 p-6 rounded-lg border border-white/5">
                                        <h3 className="text-[#22D3EE] font-mono text-sm mb-3 uppercase tracking-widest">{t.roadmap}</h3>
                                        <div className="text-gray-400 text-xs whitespace-pre-line leading-relaxed font-mono">{blueprint.roadmap}</div>
                                    </section>
                                </div>

                                <section>
                                    <h3 className="text-[#22D3EE] font-mono text-sm mb-3 uppercase tracking-widest flex items-center gap-2">
                                        <Cpu className="w-4 h-4" /> {t.tech_arch}
                                    </h3>
                                    <div className="p-4 bg-black border border-white/10 rounded font-mono text-xs text-gray-400 whitespace-pre-wrap">
                                        {blueprint.technicalArchitecture}
                                    </div>
                                </section>
                            </div>
                        ) : (
                            <div className="flex flex-col items-center justify-center h-full text-gray-500 gap-4">
                                <div className="w-8 h-8 border-2 border-[#22D3EE] border-t-transparent rounded-full animate-spin"></div>
                                <p className="font-mono text-xs">{t.architecting}</p>
                            </div>
                        )
                    ) : (
                        <div className="flex flex-col h-full gap-6">
                            {/* Progress Bar */}
                            <div className="flex justify-between items-center bg-white/5 p-4 rounded-lg border border-white/5">
                                {[
                                    { id: 'DAPP', label: t.step_dapp, icon: Terminal },
                                    { id: 'MINT_TOKEN', label: t.step_mint, icon: Coins },
                                ].map((step, idx) => {
                                    const active = buildStage === step.id || (buildStage !== 'IDLE' && idx === 0);
                                    const complete = buildStage === 'MINT_TOKEN' && step.id === 'DAPP';
                                    return (
                                        <div
                                            key={step.id}
                                            className={`flex items-center gap-3 ${active ? 'text-[#F97316] opacity-100' : 'text-gray-600 opacity-50'}`}
                                        >
                                            <div className={`w-8 h-8 rounded-full flex items-center justify-center border ${active ? 'border-[#F97316] bg-[#F97316]/10' : 'border-gray-700'}`}>
                                                {complete ? <CheckCircle2 className="w-5 h-5" /> : <step.icon className="w-4 h-4" />}
                                            </div>
                                            <span className="text-xs font-mono font-bold hidden sm:block">{step.label}</span>
                                            {idx < 1 && <div className="w-12 h-[1px] bg-gray-800 mx-2 hidden sm:block"></div>}
                                        </div>
                                    );
                                })}
                            </div>

                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 flex-1 min-h-0">
                                {/* Terminal Log */}
                                <div className="bg-black border border-white/10 rounded-lg p-4 font-mono text-xs overflow-y-auto flex flex-col">
                                    <div className="text-gray-500 mb-2 border-b border-gray-800 pb-2">{t.build_logs}</div>
                                    <div className="flex-1 space-y-1">
                                        {buildLogs.length === 0 && <span className="text-gray-700">{t.waiting}</span>}
                                        {buildLogs.map((log, i) => (
                                            <div key={i} className="text-[#22D3EE]">{`> ${log}`}</div>
                                        ))}
                                        {(isGeneratingPrompt || isGeneratingMint) && <div className="animate-pulse text-[#F97316] mt-2">_</div>}
                                    </div>
                                    {buildStage === 'DAPP' && (
                                        <div className="mt-4 grid grid-cols-2 gap-2">
                                            {[
                                                { id: 'claude', label: t.ide_claude, url: t.ide_claude_url },
                                                { id: 'codex', label: t.ide_codex, url: t.ide_codex_url },
                                                { id: 'antigravity', label: t.ide_antigravity, url: t.ide_antigravity_url },
                                                { id: 'v0', label: t.ide_v0, url: t.ide_v0_url },
                                            ].map(ide => (
                                                <button
                                                    key={ide.id}
                                                    onClick={() => window.open(ide.url, '_blank', 'noopener,noreferrer')}
                                                    className="bg-black border border-white/10 text-gray-300 hover:text-white hover:border-white/30 rounded-lg px-2 py-2 text-[10px] font-mono transition-all"
                                                >
                                                    {ide.label}
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                </div>

                                {/* Preview / Code */}
                                <div className="bg-[#111] border border-white/10 rounded-lg p-4 flex flex-col min-h-0">
                                    <div className="flex justify-between items-center mb-2 border-b border-gray-800 pb-2">
                                        <span className="text-gray-500 font-mono text-xs">{buildStage === 'MINT_TOKEN' ? t.mint_assets : t.dapp_prompt}</span>
                                        {buildStage === 'DAPP' && dappPrompt && (
                                            <button
                                                onClick={() => navigator.clipboard?.writeText(dappPrompt)}
                                                className="flex items-center gap-1 text-gray-500 hover:text-white text-xs"
                                            >
                                                <Copy className="w-3 h-3" /> {t.copy_prompt}
                                            </button>
                                        )}
                                    </div>
                                    <div className="flex-1 overflow-y-auto custom-scrollbar">
                                        {buildStage === 'MINT_TOKEN' ? (
                                            <div className="space-y-6 text-gray-300 text-xs font-mono">
                                                <div>
                                                    <div className="text-[#22D3EE] uppercase tracking-widest text-[10px] mb-2">{t.select_logo}</div>
                                                    <div className="grid grid-cols-2 gap-3">
                                                        {pumpLogos.map(logo => (
                                                            <button
                                                                key={logo.id}
                                                                onClick={() => {
                                                                    setSelectedLogoId(logo.id);
                                                                    pushIdeaUpdate(prev => ({ ...prev, selectedPumpLogoId: logo.id }));
                                                                }}
                                                                className={`border rounded-lg p-2 transition-all ${selectedLogoId === logo.id ? 'border-[#22D3EE] bg-[#22D3EE]/10' : 'border-white/10 hover:border-white/30'}`}
                                                            >
                                                                <div className="w-full aspect-square bg-black/60 rounded flex items-center justify-center"
                                                                    dangerouslySetInnerHTML={{ __html: logo.svg }}
                                                                />
                                                                <div className="mt-2 text-[10px] text-gray-500">{logo.label}</div>
                                                            </button>
                                                        ))}
                                                        {pumpLogos.length === 0 && (
                                                            <div className="text-gray-600">{t.no_assets}</div>
                                                        )}
                                                    </div>
                                                </div>

                                                <div>
                                                    <div className="text-[#22D3EE] uppercase tracking-widest text-[10px] mb-2">{t.token_form}</div>
                                                    <div className="grid grid-cols-1 gap-3">
                                                        <label className="flex flex-col gap-1">
                                                            <span className="text-[10px] text-gray-500">{t.token_name}</span>
                                                            <input
                                                                value={pumpToken.name}
                                                                onChange={(e) => {
                                                                    const next = { ...pumpToken, name: e.target.value };
                                                                    setPumpToken(next);
                                                                    pushIdeaUpdate(prev => ({ ...prev, pumpToken: next }));
                                                                }}
                                                                className="bg-black border border-white/10 rounded px-2 py-1 text-xs text-gray-200"
                                                            />
                                                        </label>
                                                        <label className="flex flex-col gap-1">
                                                            <span className="text-[10px] text-gray-500">{t.token_symbol}</span>
                                                            <input
                                                                value={pumpToken.symbol}
                                                                onChange={(e) => {
                                                                    const next = { ...pumpToken, symbol: e.target.value.toUpperCase() };
                                                                    setPumpToken(next);
                                                                    pushIdeaUpdate(prev => ({ ...prev, pumpToken: next }));
                                                                }}
                                                                className="bg-black border border-white/10 rounded px-2 py-1 text-xs text-gray-200"
                                                            />
                                                        </label>
                                                        <label className="flex flex-col gap-1">
                                                            <span className="text-[10px] text-gray-500">{t.token_desc}</span>
                                                            <textarea
                                                                rows={3}
                                                                value={pumpToken.description}
                                                                onChange={(e) => {
                                                                    const next = { ...pumpToken, description: e.target.value };
                                                                    setPumpToken(next);
                                                                    pushIdeaUpdate(prev => ({ ...prev, pumpToken: next }));
                                                                }}
                                                                className="bg-black border border-white/10 rounded px-2 py-1 text-xs text-gray-200"
                                                            />
                                                        </label>
                                                        <label className="flex flex-col gap-1">
                                                            <span className="text-[10px] text-gray-500">{t.token_supply}</span>
                                                            <input
                                                                value={pumpToken.totalSupply}
                                                                onChange={(e) => {
                                                                    const next = { ...pumpToken, totalSupply: e.target.value };
                                                                    setPumpToken(next);
                                                                    pushIdeaUpdate(prev => ({ ...prev, pumpToken: next }));
                                                                }}
                                                                className="bg-black border border-white/10 rounded px-2 py-1 text-xs text-gray-200"
                                                            />
                                                        </label>
                                                        <label className="flex flex-col gap-1">
                                                            <span className="text-[10px] text-gray-500">{t.token_website}</span>
                                                            <input
                                                                value={pumpToken.website}
                                                                onChange={(e) => {
                                                                    const next = { ...pumpToken, website: e.target.value };
                                                                    setPumpToken(next);
                                                                    pushIdeaUpdate(prev => ({ ...prev, pumpToken: next }));
                                                                }}
                                                                className="bg-black border border-white/10 rounded px-2 py-1 text-xs text-gray-200"
                                                            />
                                                        </label>
                                                        <label className="flex flex-col gap-1">
                                                            <span className="text-[10px] text-gray-500">{t.token_twitter}</span>
                                                            <input
                                                                value={pumpToken.twitter}
                                                                onChange={(e) => {
                                                                    const next = { ...pumpToken, twitter: e.target.value };
                                                                    setPumpToken(next);
                                                                    pushIdeaUpdate(prev => ({ ...prev, pumpToken: next }));
                                                                }}
                                                                className="bg-black border border-white/10 rounded px-2 py-1 text-xs text-gray-200"
                                                            />
                                                        </label>
                                                        <label className="flex flex-col gap-1">
                                                            <span className="text-[10px] text-gray-500">{t.token_telegram}</span>
                                                            <input
                                                                value={pumpToken.telegram}
                                                                onChange={(e) => {
                                                                    const next = { ...pumpToken, telegram: e.target.value };
                                                                    setPumpToken(next);
                                                                    pushIdeaUpdate(prev => ({ ...prev, pumpToken: next }));
                                                                }}
                                                                className="bg-black border border-white/10 rounded px-2 py-1 text-xs text-gray-200"
                                                            />
                                                        </label>
                                                        <label className="flex flex-col gap-1">
                                                            <span className="text-[10px] text-gray-500">{t.buy_amount}</span>
                                                            <input
                                                                value={buyAmountSol}
                                                                onChange={(e) => {
                                                                    const next = e.target.value;
                                                                    setBuyAmountSol(next);
                                                                    pushIdeaUpdate(prev => ({ ...prev, pumpBuyAmountSol: next }));
                                                                }}
                                                                placeholder="0.001"
                                                                className="bg-black border border-white/10 rounded px-2 py-1 text-xs text-gray-200"
                                                            />
                                                        </label>
                                                        <label className="flex flex-col gap-1">
                                                            <span className="text-[10px] text-gray-500">{t.token_metadata}</span>
                                                            <input
                                                                value={pumpToken.metadataUri || ''}
                                                                onChange={(e) => {
                                                                    const next = { ...pumpToken, metadataUri: e.target.value };
                                                                    setPumpToken(next);
                                                                    pushIdeaUpdate(prev => ({ ...prev, pumpToken: next }));
                                                                }}
                                                                placeholder="data:application/json;base64,..."
                                                                className="bg-black border border-white/10 rounded px-2 py-1 text-xs text-gray-200"
                                                            />
                                                        </label>
                                                    </div>
                                                </div>
                                            </div>
                                        ) : dappPrompt ? (
                                            <pre className="text-[10px] text-gray-400 font-mono whitespace-pre-wrap">
                                                {dappPrompt}
                                            </pre>
                                        ) : (
                                            <div className="flex items-center justify-center h-full text-gray-700 text-xs font-mono">
                                                {t.no_assets}
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {buildStage === 'IDLE' && (
                                <button
                                    onClick={handleStartDapp}
                                    className="w-full py-4 bg-[#F97316] text-black font-bold font-mono rounded hover:bg-[#EA580C] transition-all flex items-center justify-center gap-2 shadow-[0_0_20px_rgba(249,115,22,0.2)]"
                                >
                                    <Cpu className="w-4 h-4" /> {t.init_builder}
                                </button>
                            )}
                            {buildStage === 'DAPP' && (
                                <button
                                    onClick={handleEnterMintToken}
                                    disabled={isGeneratingPrompt}
                                    className="w-full py-4 bg-[#22D3EE] text-black font-bold font-mono rounded transition-all flex items-center justify-center gap-2 shadow-[0_0_20px_rgba(34,211,238,0.2)] disabled:opacity-60 disabled:cursor-not-allowed"
                                >
                                    <Coins className="w-4 h-4" /> {t.next_mint}
                                </button>
                            )}

                            {buildStage === 'MINT_TOKEN' && (
                                <div className="space-y-3">
                                    {mintError && (
                                        <div className="text-xs text-red-400 font-mono">{t.mint_error}: {mintError}</div>
                                    )}
                                    <button
                                        onClick={handleMintToken}
                                        disabled={!selectedLogoId || !pumpToken.name || !pumpToken.symbol || isGeneratingMint || mintStatus === 'PENDING' || mintStatus === 'SUCCESS'}
                                        className={`w-full py-4 font-bold font-mono rounded transition-all flex items-center justify-center gap-2 ${mintStatus === 'SUCCESS' ? 'bg-gray-800 text-gray-500' : 'bg-[#F97316] text-black hover:bg-[#EA580C]'} disabled:opacity-60 disabled:cursor-not-allowed`}
                                    >
                                        <Coins className="w-4 h-4" /> {mintStatus === 'SUCCESS' ? t.mint_done : (mintStatus === 'PENDING' ? t.minting : t.mint_button)}
                                    </button>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>
            {showMintSuccess && mintAddress && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm">
                    <div className="bg-[#0B1220] border border-white/10 rounded-2xl p-6 w-full max-w-md shadow-[0_0_30px_rgba(34,211,238,0.2)]">
                        <div className="flex items-center justify-between mb-4">
                            <h3 className="text-lg font-bold text-white">{t.mint_success_title}</h3>
                            <button onClick={() => setShowMintSuccess(false)} className="text-gray-400 hover:text-white">
                                <X className="w-5 h-5" />
                            </button>
                        </div>
                        <p className="text-sm text-gray-400 mb-4">{t.mint_success_body}</p>
                        <div className="space-y-2 text-xs font-mono text-gray-500">
                            <div>Mint: <span className="text-gray-300">{mintAddress}</span></div>
                            {mintTx && <div>Tx: <span className="text-gray-300">{mintTx}</span></div>}
                        </div>
                        <div className="mt-6 flex gap-3">
                            <button
                                onClick={() => {
                                    if (pumpUrl) window.open(pumpUrl, '_blank', 'noopener,noreferrer');
                                }}
                                className="flex-1 py-3 bg-[#22D3EE] text-black font-bold font-mono rounded hover:bg-[#0EA5B7] transition"
                            >
                                {t.open_pump}
                            </button>
                            <button
                                onClick={() => setShowMintSuccess(false)}
                                className="flex-1 py-3 bg-white/5 text-gray-300 font-mono rounded hover:bg-white/10 transition"
                            >
                                {t.dismiss ?? 'Dismiss'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default BlueprintModal;


