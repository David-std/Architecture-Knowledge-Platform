"""Synthetic verification of Qdrant's actual hybrid RRF and SOURCE scope controls."""
import importlib.util
import math
import unittest
from pathlib import Path
import numpy as np
from qdrant_client import QdrantClient,models

SRC=Path(__file__).with_name("s2_qdrant_rrf_external_benchmark.py")
SPEC=importlib.util.spec_from_file_location("s2_qdrant_external",SRC)
M=importlib.util.module_from_spec(SPEC);SPEC.loader.exec_module(M)

class QdrantHybridTests(unittest.TestCase):
    def test_sparse_tokenization_is_language_agnostic_and_bm25_weights_finite(self):
        docs=["Dónde está el índice de páginas","Index page lookup and indexing","Indexing in another document"]
        sv,vocab,idf=M.sparse_inputs(docs)
        self.assertEqual(len(sv),3)
        self.assertIn("donde",vocab)
        self.assertIn("index",vocab)
        self.assertTrue(all(math.isfinite(z) and z>0 for vec in sv for z in vec.values))
        q=M.sparse_query("¿Dónde INDEX?",vocab)
        self.assertEqual(len(q.indices),2)
        self.assertEqual(q.values,[1.,1.])

    def test_real_qdrant_rrf_is_filtered_by_authorized_sha(self):
        client=QdrantClient(":memory:")
        client.create_collection("akp_source_frozen",
            vectors_config={"dense":models.VectorParams(size=2,distance=models.Distance.COSINE)},
            sparse_vectors_config={"sparse":models.SparseVectorParams()})
        points=[
            models.PointStruct(id=1,vector={
                "dense":[1.,0.],"sparse":models.SparseVector(indices=[1],values=[1.])},
                payload={"window_index":0,"original_sha":"allowed"}),
            models.PointStruct(id=2,vector={
                "dense":[1.,0.],"sparse":models.SparseVector(indices=[1],values=[100.])},
                payload={"window_index":1,"original_sha":"private"}),
            models.PointStruct(id=3,vector={
                "dense":[0.,1.],"sparse":models.SparseVector(indices=[2],values=[1.])},
                payload={"window_index":2,"original_sha":"allowed"}),
        ]
        client.upsert("akp_source_frozen",points,wait=True)
        picks=M.qdrant_rank(client,np.array([1.,0.],dtype=np.float32),
                            models.SparseVector(indices=[1],values=[1.]),
                            ["allowed"],2)
        self.assertEqual(picks[0],0)
        self.assertNotIn(1,picks)
        picks_none=M.qdrant_rank(client,np.array([1.,0.],dtype=np.float32),
                            models.SparseVector(indices=[1],values=[1.]),
                            [],0)
        self.assertEqual(picks_none,[])

    def test_qdrant_fusion_prefetch_does_not_promote_unindexed_points(self):
        client=QdrantClient(":memory:")
        client.create_collection("akp_source_frozen",
            vectors_config={"dense":models.VectorParams(size=2,distance=models.Distance.COSINE)},
            sparse_vectors_config={"sparse":models.SparseVectorParams()})
        client.upsert("akp_source_frozen",[models.PointStruct(id=1,vector={
            "dense":[1.,0.],"sparse":models.SparseVector(indices=[2],values=[1.])},
            payload={"original_sha":"allowed","window_index":"forged"})],wait=True)
        with self.assertRaisesRegex(ValueError,"QDRANT_UNEXPECTED_OR_DUPLICATE_INDEX"):
            M.qdrant_rank(client,np.array([1.,0.],dtype=np.float32),
                          models.SparseVector(indices=[2],values=[1.]),["allowed"],1)

if __name__=="__main__":unittest.main()
