import os
import sys
import cv2
import numpy as np
import pytest

sys.path.insert(0, os.path.abspath("."))

from backend.app.services.face_engine import face_engine
from backend.app.services.biometric_cache import ExamBiometricCache, BiometricCacheManager
from backend.app.services.recognition_service import recognition_service
from backend.app.integrations.supabase import supabase_db
from backend.app.core.config import settings

CANONICAL_EXAM_ID = "00000000-0000-0000-0000-000000000001"

@pytest.fixture(autouse=True)
def clean_biometric_test_state():
    supabase_db._in_memory_face_profiles.clear()
    BiometricCacheManager().clear_cache(CANONICAL_EXAM_ID)
    yield
    supabase_db._in_memory_face_profiles.clear()
    BiometricCacheManager().clear_cache(CANONICAL_EXAM_ID)

@pytest.mark.asyncio
async def test_jay_enrolled_embedding_validity():
    """Verify Jay's profile in Supabase is 128-d, L2-normalized, and has finite values."""
    res = supabase_db._client.table("student_face_profiles").select("*").eq("student_id", "s-4fbd4d67").execute()
    assert res.data and len(res.data) > 0, "Jay face profile missing in Supabase"
    profile = res.data[0]
    raw_hex = profile.get("face_embedding")
    assert raw_hex, "Embedding hex string missing"
    if raw_hex.startswith("\\x"):
        raw_hex = raw_hex[2:]
    unpacked = bytes.fromhex(raw_hex)
    if len(unpacked) == 1024:
        unpacked = bytes.fromhex(unpacked.decode("ascii"))
    vec = np.frombuffer(unpacked, dtype=np.float32)
    assert vec.shape == (128,), f"Expected 128-d vector, got {vec.shape}"
    assert not np.isnan(vec).any(), "Embedding contains NaN values"
    assert not np.isinf(vec).any(), "Embedding contains Inf values"
    norm = np.linalg.norm(vec)
    assert abs(norm - 1.0) < 1e-4, f"Embedding is not normalized: norm={norm}"

@pytest.mark.asyncio
async def test_cache_contains_jay():
    """Verify active canonical exam biometric cache loads Jay with correct metadata and legacy slug resolves."""
    manager = BiometricCacheManager()
    cache = await manager.get_or_load_cache(CANONICAL_EXAM_ID, force_reload=True)
    assert "s-4fbd4d67" in cache.student_ids, f"Jay Gadhave (s-4fbd4d67) missing from canonical exam cache: {cache.student_ids}"
    meta = cache.student_metadata["s-4fbd4d67"]
    assert meta["name"] == "Jay Gadhave"
    assert meta["roll_number"] == "2025300062"

    # Verify legacy exam-01 slug also accesses the exact same cache seamlessly
    legacy_cache = await manager.get_or_load_cache("exam-01", force_reload=False)
    assert "s-4fbd4d67" in legacy_cache.student_ids

@pytest.mark.asyncio
async def test_jay_live_frame_distinguishes_from_others():
    """Verify Jay's webcam embedding matches Jay and strongly diverges from all other enrolled students."""
    img = cv2.imread("backend/scratch/current_view.jpg")
    assert img is not None, "Failed to load scratch test frame"
    dets = face_engine.detect_faces(img)
    assert len(dets) > 0, "No face detected in test frame"
    vec, _ = face_engine.extract_embedding(img, dets[0])

    manager = BiometricCacheManager()
    cache = await manager.get_or_load_cache(CANONICAL_EXAM_ID, force_reload=True)
    
    best_id, best_score, meta = cache.match_embedding(vec)
    assert best_id == "s-4fbd4d67", f"Expected Jay (s-4fbd4d67), but matched {best_id}"
    assert meta["name"] == "Jay Gadhave"
    assert best_score > 0.50, f"Expected >50% similarity for Jay, got {best_score}"

    # Verify that all other candidates have near-zero or negative similarity
    jay_idx = cache.student_ids.index("s-4fbd4d67")
    for i, sid in enumerate(cache.student_ids):
        if i == jay_idx:
            continue
        other_vec = cache.embedding_matrix[i]
        sim = face_engine.cosine_similarity(vec, other_vec)
        assert sim < 0.15, f"Expected non-candidate {sid} to have <15% similarity, got {sim}"

@pytest.mark.asyncio
async def test_unknown_face_remains_unknown():
    """Verify an unknown person / orthogonal synthetic face is classified as UNKNOWN."""
    # Generate random normalized 128-d vector
    rng = np.random.default_rng(42)
    fake_vec = rng.standard_normal(128).astype(np.float32)
    fake_vec /= np.linalg.norm(fake_vec)

    manager = BiometricCacheManager()
    cache = await manager.get_or_load_cache(CANONICAL_EXAM_ID, force_reload=True)
    _, best_score, _ = cache.match_embedding(fake_vec)
    
    # Random orthogonal vector in 128-D will have |dot| < 0.35 with 99.9% probability
    assert best_score < settings.FACE_UNCERTAIN_THRESHOLD, f"Random face got {best_score}, should be < {settings.FACE_UNCERTAIN_THRESHOLD}"

@pytest.mark.asyncio
async def test_exam_cache_isolation():
    """Verify an empty or isolated exam does not leak candidates from other exams."""
    manager = BiometricCacheManager()
    # Query non-existent exam
    with pytest.raises(Exception):
        await manager.get_or_load_cache("non-existent-exam-999", force_reload=True)
