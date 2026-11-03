package db

//Query holds the query struct for this database
type Query struct {
	Selector interface{}   `json:"selector"`
	Sort     []interface{} `json:"sort,omitempty"`
	Limit    int           `json:"limit,omitempty"`
	Skip     int           `json:"skip,omitempty"`
	Fields   []string      `json:"fields,omitempty"`
}

//OPERATIONS

//OpAnd holds the "and" operation struct for this database
type OpAnd struct {
	Op []interface{} `json:"$and"`
}

/*Add appends a condition to this structure
 */
func (o *OpAnd) Add(condition interface{}) {
	o.Op = append(o.Op, condition)
}

//OpOr holds the "or" operation struct for this database
type OpOr struct {
	Op []interface{} `json:"$or"`
}

/*Add appends a condition to this structure
 */
func (o *OpOr) Add(condition interface{}) {
	o.Op = append(o.Op, condition)
}

//OpNot holds the "or" operation struct for this database
type OpNot struct {
	Op []interface{} `json:"$not"`
}

/*Add appends a condition to this structure
 */
func (o *OpNot) Add(condition interface{}) {
	o.Op = append(o.Op, condition)
}

//OpNor holds the "nor" operation struct for this database
type OpNor struct {
	Op []interface{} `json:"$nor"`
}

/*Add appends a condition to this structure
 */
func (o *OpNor) Add(condition interface{}) {
	o.Op = append(o.Op, condition)
}

//OpAll holds the "all" operation struct for this database
type OpAll struct {
	Op []interface{} `json:"$all"`
}

/*Add appends a condition to this structure
 */
func (o *OpAll) Add(condition interface{}) {
	o.Op = append(o.Op, condition)
}

//CondEq holds the "equal" comparison struct for this database
type CondEq struct {
	With interface{} `json:"$eq"`
}

//CondLte holds the "less than equal" comparison struct for this database
type CondLte struct {
	With interface{} `json:"$lte"`
}

//Condlt holds the "less than" comparison struct for this database
type Condlt struct {
	With interface{} `json:"$lt"`
}

//CondGte holds the "greater than equal" comparison struct for this database
type CondGte struct {
	With interface{} `json:"$gte"`
}

//CondGt holds the "greater than" comparison struct for this database
type CondGt struct {
	With interface{} `json:"$gt"`
}

//CondIn holds the "inside" comparison struct for this database
type CondIn struct {
	With []interface{} `json:"$in"`
}

/*Add appends a condition to this structure
 */
func (c *CondIn) Add(condition interface{}) {
	c.With = append(c.With, condition)
}

//CondNin holds the "not inside" comparison struct for this database
type CondNin struct {
	With []interface{} `json:"$nin"`
}

/*Add appends a condition to this structure
 */
func (c *CondNin) Add(condition interface{}) {
	c.With = append(c.With, condition)
}
