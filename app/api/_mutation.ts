// Both statements run in one D1 batch transaction. The unique mutation ID makes
// the event conditional on this exact successful compare-and-swap, not just a status.
export const UPDATE_TASK_SQL = `UPDATE tasks SET status = ?, assignee_id = ?, assignee_name = ?, result_url = ?, result_note = ?, updated_at = ?, version = version + 1, mutation_id = ? WHERE id = ? AND version = ?`;
export const INSERT_EVENT_SQL = `INSERT INTO task_events (id, task_id, actor_name, type, body, created_at, task_version) SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM tasks WHERE id = ? AND mutation_id = ?)`;
