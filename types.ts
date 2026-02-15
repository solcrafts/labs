export type Ecosystem = 'Solana';
export type Sector = 'PUMP' | 'DeFi' | 'SocialFi' | 'GameFi' | 'Infra' | 'DePin' | 'NFT' | 'DAO';
export type Language = 'en' | 'zh-CN' | 'zh-TW' | 'ru';

export interface ForgeConfig {
  mode: 'TARGETED' | 'RANDOM';
  ecosystems: Ecosystem[];
  sectors: Sector[];
  quantity: number;
  degenLevel: number; // 0 - 100
  userContext?: string;
}

export interface Idea {
  id: string;
  title: string;
  tagline: string;
  description: string;
  ecosystem: string;
  sector: string;
  degenScore: number;
  features: string[];
  status: 'GENERATED' | 'VERIFYING' | 'VERIFIED' | 'FAILED';
  verificationResult?: VerificationResult;
  blueprint?: Blueprint;
  dappPrompt?: string;
  pumpToken?: PumpTokenInfo;
  pumpLogos?: PumpLogoOption[];
  selectedPumpLogoId?: string;
  pumpBuyAmountSol?: string;
  builderStage?: 'IDLE' | 'DAPP' | 'MINT_TOKEN';
  mintStatus?: 'IDLE' | 'PENDING' | 'SUCCESS' | 'ERROR';
  mintTx?: string;
  mintAddress?: string;
  mintError?: string;
  mintedAt?: number;
  language?: Language;
}

export interface VerificationResult {
  isUnique: boolean;
  similarProjects: Array<{ name: string; url?: string; description?: string }>;
  pivotSuggestion?: string;
  notes?: string;
}

export interface Blueprint {
  overview: string;
  tokenomics: string;
  roadmap: string;
  technicalArchitecture: string;
  contractCode?: string;
  frontendSnippet?: string;
  deploymentUrl?: string;
}

export interface PumpLogoOption {
  id: string;
  label: string;
  svg: string;
}

export interface PumpTokenInfo {
  name: string;
  symbol: string;
  description: string;
  website?: string;
  twitter?: string;
  telegram?: string;
  totalSupply?: string;
  metadataUri?: string;
}

export interface LogMessage {
  id: string;
  text: string;
  type: 'info' | 'success' | 'warning' | 'error';
  timestamp: number;
}

export interface IdeaBatch {
  id: string;
  label: string;
  createdAt: number;
  ideas: Idea[];
}

export interface AISettings {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}
