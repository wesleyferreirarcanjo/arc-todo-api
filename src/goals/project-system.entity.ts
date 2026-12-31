import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

/** A system of a project. A row with a parent is a feature of that system. */
@Entity('project_systems')
export class ProjectSystem {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'project_id', type: 'uuid' }) projectId: string;
  @Column({ name: 'parent_id', type: 'uuid', nullable: true }) parentId: string | null;
  @Column('text') name: string;
  @Column({ type: 'text', nullable: true }) about: string | null;
  @Column({ default: false }) shared: boolean;
  @Column({ name: 'sort_order', type: 'int', default: 0 }) sortOrder: number;
  @Column({ name: 'map_id', type: 'text', nullable: true }) mapId: string | null;
  @Column({ name: 'record_id', type: 'text', nullable: true }) recordId: string | null;
}
