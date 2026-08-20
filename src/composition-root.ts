import type { AppConfig } from './adapters/config/config.js';
import { InMemoryKnowledgeRepository } from './adapters/memory/in-memory-knowledge-repository.js';
import { InMemoryProposalStore } from './adapters/memory/in-memory-proposal-store.js';
import { InMemorySearchIndex } from './adapters/memory/in-memory-search-index.js';
import { BasicPrivacyScanner } from './adapters/security/basic-privacy-scanner.js';
import { SystemClock } from './adapters/time/system-clock.js';
import { KnowledgeService } from './application/knowledge-service.js';

export function createInMemoryApplication(config: AppConfig): KnowledgeService {
  const clock = new SystemClock();
  return new KnowledgeService(
    new InMemoryKnowledgeRepository(),
    new InMemorySearchIndex(),
    new BasicPrivacyScanner(),
    new InMemoryProposalStore(clock),
    clock,
    config,
  );
}
