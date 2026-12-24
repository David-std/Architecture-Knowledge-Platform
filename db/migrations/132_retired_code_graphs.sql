-- Every map sent makes a whole new revision of a project's code graph, so the
-- ones no longer in use are removed. Removing a node looks for its edges.
create index federated_graph_edges_from_node_idx
  on federated_graph_edges(from_node_id);
create index federated_graph_edges_to_node_idx
  on federated_graph_edges(to_node_id);
