from pydantic import BaseModel
from typing import List, Optional

class KnowledgeIndexRequest(BaseModel):
    tenant_id: str
    doc_id: str
    content: str
    metadata: Optional[dict] = None

class KnowledgeSearchRequest(BaseModel):
    tenant_id: str
    query: str
    top_k: int = 3
